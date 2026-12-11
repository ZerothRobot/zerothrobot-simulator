// 纯 JS 的 ONNX MLP 推理。
//
// m1Edu 的策略（m1-edu-18dof.onnx）是一个 4 层 Gemm + Elu 的 MLP（235 → 512 → 256 → 128 → 18）。
// 线上实测：为了跑它要额外拉 3.6 MB 的 ort-wasm-simd-threaded.wasm.gz（一个 LFS 对象 = 一次 302 跳
// + 0.1–2.8 s 浮动首字节 + ~1 MB/s），而这张图用几十行 JS 就能跑。
//
// 只认「Gemm / Elu 交替、单输入单输出、权重是 float32 raw_data」这种最简单的图；
// 任何一处不符（算子、属性、维度链、数据类型）都返回 null，由调用方回退 ORT，不猜、不降级。
//
// 数值口径：权重按 float32 读入，累加用 JS 的 double，最后写回 Float32Array。
// 与 ORT 的逐帧差异在 .tmp/mlp-verify.mjs 里实测（见交接单 §24），超出阈值就回退 ORT。


import { tr } from "./i18n.js";

const DTYPE_FLOAT = 1;

// 已知是纯 MLP 的策略图（.tmp/onnx-inspect.mjs 逐个查过：Gemm/Elu 交替、float32 raw_data）。
// 只用于「启动时要不要预取 ORT 的 wasm」这个提前量决策；运行时仍然会真的解析一遍，
// 解析不了就回退 ORT（那时 wasm 要现拉，慢一点但行为不变）。
// 不在表里的 ONNX 策略（int8 动态量化的跟踪图）照旧预取 ORT。
const KNOWN_MLP_FILES = new Set([
  "/policies/m1_edu/velocity/m1-edu-18dof.onnx",
  "/policies/bridge/walk/bridge-walk-98-01.onnx",
  "/policies/origo/velocity/origo-amp.onnx",
]);

export function isKnownMlpPolicy(policy) {
  return !!policy && KNOWN_MLP_FILES.has(policy.file);
}

function readVarint(bytes, pos) {
  let value = 0;
  let shift = 0;
  for (;;) {
    const byte = bytes[pos];
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [value, pos];
}

// 遍历一个 protobuf message 的字段：handler(field, wireType, value, range)
function walk(bytes, start, end, handler) {
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(bytes, pos);
    const field = tag >>> 3;
    const wire = tag & 7;
    pos = p1;
    if (wire === 0) {
      const [value, p2] = readVarint(bytes, pos);
      pos = p2;
      handler(field, wire, value, null);
    } else if (wire === 1) {
      handler(field, wire, null, [pos, pos + 8]);
      pos += 8;
    } else if (wire === 2) {
      const [len, p2] = readVarint(bytes, pos);
      handler(field, wire, null, [p2, p2 + len]);
      pos = p2 + len;
    } else if (wire === 5) {
      handler(field, wire, null, [pos, pos + 4]);
      pos += 4;
    } else {
      throw new Error(tr("mlp-policy: 不支持的 wire type {0}", wire));
    }
  }
}

function utf8(bytes, range) {
  let out = "";
  for (let i = range[0]; i < range[1]; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

function parseTensor(bytes, range) {
  const tensor = { dims: [], dataType: 0, name: "", raw: null };
  walk(bytes, range[0], range[1], (field, wire, value, r) => {
    if (field === 1 && wire === 0) tensor.dims.push(value);
    else if (field === 1 && wire === 2) {
      let p = r[0];
      while (p < r[1]) {
        const [v, np] = readVarint(bytes, p);
        tensor.dims.push(v);
        p = np;
      }
    } else if (field === 2 && wire === 0) tensor.dataType = value;
    else if (field === 8 && wire === 2) tensor.name = utf8(bytes, r);
    else if (field === 9 && wire === 2) tensor.raw = r;
  });
  return tensor;
}

function parseNode(bytes, range) {
  const node = { inputs: [], outputs: [], op: "", attributes: {} };
  walk(bytes, range[0], range[1], (field, wire, value, r) => {
    if (field === 1 && wire === 2) node.inputs.push(utf8(bytes, r));
    else if (field === 2 && wire === 2) node.outputs.push(utf8(bytes, r));
    else if (field === 4 && wire === 2) node.op = utf8(bytes, r);
    else if (field === 5 && wire === 2) {
      // AttributeProto：1=name 2=f(float32) 3=i(int64) 4=s(bytes) 20=type
      const attribute = { name: "", i: 0, f: null };
      walk(bytes, r[0], r[1], (f, w, v, rr) => {
        if (f === 1 && w === 2) attribute.name = utf8(bytes, rr);
        else if (f === 3 && w === 0) attribute.i = v;
        else if (f === 2 && w === 5) {
          const view = new DataView(bytes.buffer, bytes.byteOffset + rr[0], 4);
          attribute.f = view.getFloat32(0, true);
        }
      });
      node.attributes[attribute.name] = attribute;
    }
  });
  return node;
}

function float32View(bytes, range) {
  // raw_data 是小端 float32；拷一份对齐的 buffer，避免未对齐的 DataView 抛错。
  const length = range[1] - range[0];
  const copy = new Uint8Array(length);
  copy.set(bytes.subarray(range[0], range[1]));
  return new Float32Array(copy.buffer);
}

/**
 * 解析 ONNX 并判断它是不是「Gemm/Elu 交替的 MLP」。
 * @returns {{inputName: string, outputName: string, layers: Array<{w: Float32Array, b: Float32Array, inDim: number, outDim: number, alpha: number|null}>} | null}
 */
export function parseOnnxMlp(modelBytes) {
  let bytes;
  try {
    bytes = modelBytes instanceof Uint8Array ? modelBytes : new Uint8Array(modelBytes);
  } catch {
    return null;
  }
  let graphRange = null;
  try {
    walk(bytes, 0, bytes.length, (field, wire, value, range) => {
      if (field === 7 && wire === 2) graphRange = range;
    });
    if (!graphRange) return null;
    const nodes = [];
    const tensors = new Map();
    walk(bytes, graphRange[0], graphRange[1], (field, wire, value, range) => {
      if (field === 1 && wire === 2) nodes.push(parseNode(bytes, range));
      else if (field === 5 && wire === 2) {
        const tensor = parseTensor(bytes, range);
        tensors.set(tensor.name, tensor);
      }
    });
    if (nodes.length < 3 || nodes.length % 2 === 0) return null;

    const layers = [];
    let inputName = null;
    let outputName = null;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const isLast = i === nodes.length - 1;
      if (isLast) {
        if (node.op !== "Gemm" || node.inputs.length !== 3 || node.outputs.length !== 1) return null;
      } else if (i % 2 === 0) {
        if (node.op !== "Gemm" || node.inputs.length !== 3 || node.outputs.length !== 1) return null;
      } else if (node.op !== "Elu" || node.inputs.length !== 1 || node.outputs.length !== 1) {
        return null;
      }
      if (i % 2 === 1) {
        // Elu：只接受默认 alpha=1（或显式 alpha=1），其它一律回退。
        const alpha = node.attributes.alpha;
        if (alpha && alpha.f !== null && Math.abs(alpha.f - 1) > 1e-6) return null;
        const previous = layers[layers.length - 1];
        previous.alpha = 1;
        if (node.inputs[0] !== previous.outputName) return null;
        continue;
      }
      // Gemm：属性只允许 alpha/beta/transA/transB，且必须是 alpha=1、beta=1、transA=0、transB∈{0,1}。
      for (const name of Object.keys(node.attributes)) {
        if (!["alpha", "beta", "transA", "transB"].includes(name)) return null;
      }
      const { alpha, beta, transA, transB } = node.attributes;
      if (alpha && alpha.f !== null && Math.abs(alpha.f - 1) > 1e-6) return null;
      if (beta && beta.f !== null && Math.abs(beta.f - 1) > 1e-6) return null;
      if (transA && transA.i !== 0) return null;
      const transposed = transB ? transB.i : 0;
      if (transposed !== 0 && transposed !== 1) return null;
      const weight = tensors.get(node.inputs[1]);
      const bias = tensors.get(node.inputs[2]);
      if (!weight || !bias) return null;
      if (weight.dataType !== DTYPE_FLOAT || bias.dataType !== DTYPE_FLOAT) return null;
      if (!weight.raw || !bias.raw) return null;
      if (weight.dims.length !== 2 || bias.dims.length !== 1) return null;
      // transB=1：权重按 [out, in] 存（y = x·Wᵀ）；transB=0：按 [in, out] 存，这里统一转成 [out, in]。
      const outDim = transposed ? weight.dims[0] : weight.dims[1];
      const inDim = transposed ? weight.dims[1] : weight.dims[0];
      if (bias.dims[0] !== outDim) return null;
      if (weight.raw[1] - weight.raw[0] !== outDim * inDim * 4) return null;
      if (bias.raw[1] - bias.raw[0] !== outDim * 4) return null;
      const previous = layers[layers.length - 1];
      if (previous && previous.outDim !== inDim) return null;
      let w = float32View(bytes, weight.raw);
      if (!transposed) {
        const transposedWeight = new Float32Array(outDim * inDim);
        for (let i2 = 0; i2 < inDim; i2 += 1) {
          for (let j2 = 0; j2 < outDim; j2 += 1) transposedWeight[j2 * inDim + i2] = w[i2 * outDim + j2];
        }
        w = transposedWeight;
      }
      if (i === 0) inputName = node.inputs[0];
      layers.push({
        w,
        b: float32View(bytes, bias.raw),
        inDim,
        outDim,
        alpha: null,
        outputName: node.outputs[0],
      });
      if (isLast) outputName = node.outputs[0];
    }
    if (!inputName || !outputName) return null;
    // 除最后一层外每层都必须跟着一个 Elu；最后一层不能有激活。
    for (let l = 0; l < layers.length; l += 1) {
      const isLastLayer = l === layers.length - 1;
      if (isLastLayer ? layers[l].alpha !== null : layers[l].alpha === null) return null;
    }
    return { inputName, outputName, layers };
  } catch {
    return null;
  }
}

/**
 * 造一个和 ort.InferenceSession 同形（inputNames / outputNames / run）的会话。
 * 解析不了就返回 null，调用方照旧走 ORT。
 */
export function createMlpSession(modelBytes) {
  const mlp = parseOnnxMlp(modelBytes);
  if (!mlp) return null;
  const { layers, inputName, outputName } = mlp;
  const lastIndex = layers.length - 1;
  // 隐藏层激活缓冲复用（每帧不再分配），只有输出数组每帧新给一份，避免调用方持有引用时被覆盖。
  const scratch = layers.map((layer, index) => (index === lastIndex ? null : new Float32Array(layer.outDim)));
  return {
    inputNames: [inputName],
    outputNames: [outputName],
    inputSize: layers[0].inDim,
    outputSize: layers[lastIndex].outDim,
    // loadSelection 用 inputMetadata[0].shape.at(-1) / outputMetadata[0].shape.at(-1) 校验维度，
    // 形状按 ORT 的口径给（batch 维固定 1，末维是特征维）。
    inputMetadata: [{ name: inputName, isTensor: true, type: "float32", shape: [1, layers[0].inDim] }],
    outputMetadata: [{ name: outputName, isTensor: true, type: "float32", shape: [1, layers[lastIndex].outDim] }],
    isMlpSession: true,
    run(feeds) {
      const feed = feeds[inputName];
      const source = feed?.data;
      if (!source || source.length !== layers[0].inDim) {
        throw new Error(tr("mlp-policy: 输入维度不匹配 {0} / {1}", source?.length, layers[0].inDim));
      }
      let x = source;
      for (let l = 0; l < layers.length; l += 1) {
        const { w, b, inDim, outDim } = layers[l];
        const y = l === lastIndex ? new Float32Array(outDim) : scratch[l];
        for (let j = 0; j < outDim; j += 1) {
          let sum = b[j];
          const base = j * inDim;
          let i = 0;
          const limit = inDim - 3;
          for (; i < limit; i += 4) {
            sum += x[i] * w[base + i] + x[i + 1] * w[base + i + 1] + x[i + 2] * w[base + i + 2] + x[i + 3] * w[base + i + 3];
          }
          for (; i < inDim; i += 1) sum += x[i] * w[base + i];
          y[j] = l === lastIndex ? sum : (sum > 0 ? sum : Math.exp(sum) - 1);
        }
        x = y;
      }
      return { [outputName]: { data: x, dispose() {} } };
    },
  };
}
