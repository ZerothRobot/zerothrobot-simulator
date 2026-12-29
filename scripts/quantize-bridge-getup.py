"""Run after importing Bridge FP32 weights. Tested with onnx 1.24.0 and onnxruntime 1.32.0."""
from pathlib import Path

import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic


def main():
    folder = Path(__file__).resolve().parents[1] / "public/policies/bridge/getup"
    for name in ("F15L", "K27"):
        source = folder / f"{name}.onnx"
        target = folder / f"{name}-int8.onnx"
        quantize_dynamic(str(source), str(target), per_channel=True, weight_type=QuantType.QInt8)
        onnx.checker.check_model(str(target))
        print(name, source.stat().st_size, "->", target.stat().st_size)


if __name__ == "__main__":
    main()
