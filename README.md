# ZerothRobot Simulator

**English** · [简体中文](README.zh-CN.md) · **[Live demo](https://huggingface.co/spaces/ZerothRobot/ZerothRobot-simulator)**

Run humanoid control policies in your browser. Walk up stairs, play football, or follow a dance routine.

<p align="center">
  <a href="media/bridge-breakdance.gif"><img src="media/bridge-breakdance.gif" width="32%" alt="Bridge performing breakdance footwork"></a>
  <a href="media/m1-edu-spiral.gif"><img src="media/m1-edu-spiral.gif" width="32%" alt="M1-EDU performing the spiral dance"></a>
  <a href="media/roborigo-stairs.gif"><img src="media/roborigo-stairs.gif" width="32%" alt="Roborigo climbing stairs under velocity control"></a>
</p>

MuJoCo simulates the physics in WebAssembly, Three.js renders the scene, and policy inference runs locally. No installation is required for the live demo.

## Try the three demos

By default, the simulator opens with **M1-EDU** on the football pitch. On desktop, select a robot at the top left and a policy in the bottom bar. On mobile, the robot, policy, and motion selectors are at the top.

1. **Bridge · 21 DOF** — Choose **Whole-body motion tracking**, open the motion list, and select **Breakdance**.
2. **M1-EDU · 18 DOF** — Choose **Whole-body motion tracking** and select **Spiral dance**. Use the speed selector to slow down the motion.
3. **Roborigo · 21 DOF** — Choose **Velocity tracking**, open **Scene → Stairs**, and hold **W** to walk forward. Enable **Physics lens** to see foot contact forces and the center of mass.

| Control | Action |
| --- | --- |
| W / S, A / D or arrow keys | Walk forward, backward, or sideways |
| Q / E | Turn left or right |
| Double-click or long-press the ground | Walk to a target |
| Drag the robot or the ball | Apply a force or reposition the ball |
| Virtual joysticks or gamepad | Move with the left stick and turn with the right |
| Esc or click outside the motion list | Close the desktop motion picker |

**Scene** offers a football pitch, flat training ground, ramp, stairs, random blocks, and mixed terrain. **Telemetry** shows inference time, control frequency, body position, contacts, and orientation. On mobile, open **More** for the score and simulation speed.

## Run locally

Use Node.js 22 (the version used in CI), npm, and Git LFS. The robot meshes, motion clips, and ONNX models include files tracked by Git LFS.

```bash
git lfs install
git clone https://github.com/ZerothRobot/zerothrobot-simulator.git
cd zerothrobot-simulator
git lfs pull
npm ci
npm run dev
```

Open [localhost:5173](http://127.0.0.1:5173/) or the URL printed by Vite. To choose a port, run `npm run dev -- --port 5174`. The first run packs STL meshes and compresses policy and motion assets. Later runs reuse the cache. If a model fails to load after cloning, check `git lfs status` and run `git lfs pull`.

| Command | Result |
| --- | --- |
| `npm run dev` | Start Vite with hot module replacement |
| `npm run assets:compress` | Pack visual and physics meshes, compress assets, and update the size manifest |
| `npm run build` | Build the static site in `dist/` and prune unused assets |
| `npm run build:space` | Build the Hugging Face Space in `dist-space/` |
| `npm test` | Run the main Node.js test suite |
| `npm run test:quantization` | Run quantization regression tests |
| `npm run check` | Run both builds and both test suites |
| `npm run test:browser` | Run desktop and mobile browser checks |
| `npm run deploy:space` | Preview a Space release without pushing |

## Bridge fall recovery

Open [Bridge in velocity mode](http://127.0.0.1:5173/?robot=bridge) and quickly drag the torso to knock it over. Release the movement keys and center both sticks. Walk stops while the robot settles under damping with simulator-side soft joint limits. Recovery requires 0.5 continuous seconds at 31.8°–148.2° tilt with joint speeds below 0.5 rad/s and body angular speed below 0.25 rad/s. Any violation resets the timer.

The simulator loads F15L or K27 on demand (per-channel dynamic INT8, about 7.5 MB each compressed), prepares the pose, and holds the final standing target. The simulator hands control back to Walk after two seconds in hold. After a preparation timeout, the simulator retries up to three times per fall. Each retry requires all entry conditions to be met again. Use Reset if recovery stops. Motion tracking runs independently.

Run `npm run test:getup` to check 12 initial poses, two seconds of standing with both feet loaded, and eight impacts during walking on flat ground in MuJoCo WASM. These simulation cases do not establish hardware readiness or guarantee recovery from every fall.

## Gamepad setup

Press a button or move a stick after the page loads so the browser can expose the controller through `navigator.getGamepads()`. The simulator supports Xbox and compatible controllers on Windows, macOS, and Linux. It can detect devices with missing mappings or reassigned indices and allows a 1.2-second grace period for brief disconnects.

Standard layouts use axes 0, 1, and 2. On DirectInput-style devices where axis 2 is a trigger, the right stick uses axis 3. Some unmapped four-axis devices on Safari use the standard layout. Override detection with `?gamepad=standard`, `?gamepad=directinput`, or `window.simulatorGamepadLayout`. Run `simulatorGamepadInfo()` in the browser console to inspect the device ID, mapping, axes, inferred layout, and polling counters.

## How it works

### Physics and control

MuJoCo compiles MJCF in the browser. [physics-xml.js](src/simulator/physics-xml.js) separates visual geometry from collision geometry. The simulator computes the number of physics substeps from the model timestep. A 50 Hz policy with a 2 ms timestep runs ten physics steps per action.

The controller computes joint torque as `τ = kp · (defaultPose + action · actionScale − q) − kd · dq` and clamps each joint to its effort limit. Bridge motion tracking models 20 ms of IMU delay and 8 ms of motor delay, with a 25 N·m ankle torque limit. The simulator pauses physics and inference when the page is hidden and resumes on return.

### Policies and quantization

Compatible float32 MLPs run through [mlp-policy.js](src/simulator/mlp-policy.js). Other models use ONNX Runtime Web.

| Policy | Robot | Inputs | Model |
| --- | --- | --- | --- |
| Velocity tracking | All three | Robot-specific observations and velocity commands | FP32, 1–2 MB |
| Whole-body tracking | M1-EDU | 600 history values and 460 goal values | INT8 |
| Whole-body tracking | Roborigo | 10 observation frames and 10 future targets | SuperMimic INT8, 8.0 MB (FP32, 31.7 MB) |
| Whole-body tracking | Bridge | `obs_hist[1,690]` and five reference tensors | Dynamic INT8, 8.2 MB (FP32, 30.8 MB) |

The Bridge benchmark covers Mongolian dance, breakdance, backflip, and back tuck. In the recorded closed-loop comparison, peak tilt differed by at most 1.3°, landing heights matched, and INT8 inference was about 1.7× faster. Per-channel quantization produced RMS errors of 0.009–0.013 rad and peak errors of 0.068–0.143 rad. With `per_channel=False`, the errors reached 0.025 rad RMS and 0.29 rad peak.

### Football and appearance

The 5 × 3.75 m pitch uses a 4:3 texture. The boards constrain the ball while allowing robots to cross. The goal opening measures 1.08 × 0.75 m, with a depth of 0.35 m and a post radius of 0.0089 m. A goal counts when the ball center crosses the line between the posts below the crossbar. The simulator increments the score and resets the play.

The ball has a radius of 0.06 m and a mass of 0.16 kg. Its MuJoCo parameters are `friction="0.6 0.01 0.01"`, `solref="0.02 1"`, and `condim=3`. [FOOTBALL.ballRollResist](src/simulator/terrain-model.js) controls additional rolling resistance and defaults to zero.

Roborigo has six finishes in **Appearance** — Red Gold, Warm Sand, Blue and White, Porcelain, Obsidian, and Ocean Blue. M1-EDU uses graphite and Bridge uses silver. Part-level material rules leave the physics meshes unchanged.

## Source map

The single-page entry point is [index.html](index.html). Most runtime modules live in [src/simulator](src/simulator/).

| Area | Files |
| --- | --- |
| Startup, robot selection, and policy catalog | `main.js`, `config.js`, `policy-selection.js` |
| Physics, terrain, control, and scheduling | `physics-xml.js`, `terrain-model.js`, `policy-runtime.js`, `fixed-step-loop.js`, `simulation-lifecycle.js` |
| Robot poses, gains, and motion references | `bridge.js`, `bridge-walk.js`, `bridge-motion.js`, `m1-edu.js`, `m1-tracking.js`, `supermimic.js` |
| Mesh loading and OMSH v2 decoding | `robot-assets.js`, `mesh-pack.js` (int16 and meshopt) |
| Rendering and materials | `scene.js`, `quality.js`, `appearance-*.js`, `product-appearance.js` |
| Input, navigation, and camera | `user-controls.js`, `gamepad.js`, `walk-target.js`, `camera-follow.js` |
| Overlays and feedback | `physics-lens.js`, `telemetry.js`, `onboarding.js`, `errors.js` |
| Shared utilities and runtime assets | [src/shared](src/shared/), [public](public/) |
| Packaging, release tools, and tests | [scripts](scripts/), [tests](tests/) |

Development builds expose `window.__simulatorDebug` for scripted checks. Use `startRun`, `stopRun`, `stepFrames`, `setCamera`, `setCommand`, `setDelay`, `setEffortScale`, `probeOnnx`, `policyState`, and `ghostInfo` to inspect a run. The production build also exposes `simulatorGamepadInfo()`.

## Testing and maintenance

The test suites cover MJCF contracts, policy selection, motion windows, quaternions, fixed-step scheduling, mesh decoding, appearance rules, asset manifests, and build output. [verify-policy-package.py](scripts/verify-policy-package.py) checks MJCF alignment, FP32/INT8 reference outputs, and asset hashes.

### Browser regression

Start a local server and a Chrome instance with a Chrome DevTools Protocol endpoint. The default endpoint is `http://127.0.0.1:9222`. Use `--cdp` for another endpoint.

```bash
npm run test:browser -- --url http://127.0.0.1:5173/ --profiles desktop,phone
node scripts/verify-layout.mjs --url http://127.0.0.1:5173/ --cdp http://127.0.0.1:9222
```

[verify-browser.mjs](scripts/verify-browser.mjs) checks robot appearance and Bridge motion tracking. [verify-layout.mjs](scripts/verify-layout.mjs) checks viewport changes, control placement, and paused rendering. The capture and audit scripts share [browser-harness.mjs](scripts/lib/browser-harness.mjs).

### Repair the Bridge visual mesh

```bash
python -m venv .venv
.venv/bin/python -m pip install -r scripts/requirements-visual-mesh.txt
.venv/bin/python scripts/repair-visual-meshes.py --robot bridge --meshes waist_yaw_link.STL --target-faces 80000
node scripts/pack-meshes.mjs --robot bridge
```

On Windows, use `.venv/Scripts/python`. The repair tool reads the original chest shell STL and writes a visual copy to `public/robot/bridge/visual/`. It uses 0.75 mm voxel reconstruction, largest-component filtering, quadric decimation, and Taubin smoothing. It preserves the original STL, MJCF, physics meshes, joints, and policies.

## Deployment

For static hosting, serve `dist/` after `npm run build`. Use `BASE_URL=/subpath/ npm run build` for a subdirectory on a POSIX shell.

### Hugging Face Spaces

Keep the source and deployment repositories separate. The deployment clone defaults to `../zerothrobot-simulator-space`. Use `--space-dir` for a different path relative to the source repository. The release script syncs only `dist-space/` and preserves the deployment clone’s `.git`.

```bash
npm run deploy:space
npm run deploy:space -- --push
```

The first command runs checks, builds, validates artifacts, and reports changes. **The second command pushes both repositories.** It requires clean worktrees, the source branch `sim`, the deployment branch `main`, and a reachable Chrome DevTools endpoint. Use the system Git credential manager for both remotes.

After pushing, the script waits for the expected Space commit to reach `RUNNING` and runs the live browser regression. Use `--space-url` to override the URL inferred from the Space remote. A failed live check returns a nonzero exit code and leaves the pushed commits in place. The deployment commit records the source revision.

## Contributing

Use Conventional Commits. Keep simulator code in `src/simulator/` and runtime assets in `public/`. Update the corresponding local contract notes in `docs/` when changing policies, motions, or meshes. README recordings live in [media](media/).
