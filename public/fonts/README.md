# 自托管字体

界面文字全部走随包的像素体（`src/simulator/fonts.css` 声明），展会机器与开发机渲染一致。
排版语言取自 Zeroth 官网：点阵展示体 + 等宽标签；正文也换成像素体，界面里不再有平滑字体。

| 家族 | 用途 | 字重 | 体积 | 许可 |
| --- | --- | --- | --- | --- |
| Doto | 展示体：拉丁字母与数字（点阵） | 可变 100–900 | 5 KB | OFL-1.1（`doto/OFL.md`） |
| 缝合像素 12px 比例（Fusion Pixel Font） | 正文、按钮、选项 | 单字面，覆盖 100–900（不叠伪粗体） | 26 KB | OFL-1.1（`fusion-pixel/OFL.md`） |
| 缝合像素 12px 等宽 | 读数与标签（等宽，数值不抖） | 单字面，覆盖 100–900 | 26 KB | 同上 |
| 缝合像素 10px 比例 | 20 / 30px 的小标题 | 单字面，覆盖 100–900 | 23 KB | 同上 |
| Noto Sans SC | 像素体缺字时的兜底 | 400–500、600、700–800 | 411 KB | OFL-1.1（`noto-sans-sc/OFL.txt`） |

合计约 491 KB。Doto 是 Google Fonts 的 `latin` 子集；四套汉字字体都是按界面用字裁剪的子集
（清单见各自的 `characters-*.md` / `characters.md`）。

## 像素体只能落在原生字号的整数倍上

缝合像素的每个笔画都是 1×1 的方格，字号不是原生字号的整数倍时方格被缩放成不同粗细的横竖线，
看着像糊掉的点阵。所以：

- 12px 字体（比例 / 等宽）只用在 12 / 24 / 36 / 48px，10px 字体只用在 10 / 20 / 30px；
  令牌 `--px-12` / `--px-mono` / `--px-10` / `--display` / `--display-10` 把字族与字号档位绑在一起
  （`ui/tokens.css`），组件里字号与字族必须成对出现；
- 行高取偶数像素、字距取整像素（这几套字体的内容区高度都是偶数，基线才落在整像素上）；
- 中文大标题按 24 / 36px 定档，进球横幅用 `round(10vmin, 12px)` 吸附到整数倍（`ui/i18n.css`）；
- 像素体只有一个字面，但 `@font-face` 把字重范围写成 100–900，浏览器就不会给它叠"伪粗体"；
  `body` 上另有 `font-synthesis: none`，斜体也不合成；
- Doto 建议 700–900：400 的点太小，12–14px 时几乎读不出（所以 12px 的编号用等宽像素体，不用 Doto）。

## 汉字子集怎么重生成

界面文案新增字符时重跑一次（产物已入库，平时不用跑）：

```bash
# 缺字兜底（Noto Sans SC）
npm i --no-save subset-font fontkit @expo-google-fonts/noto-sans-sc
node scripts/build-cjk-font.mjs

# 三套像素体（12px 比例 / 12px 等宽 / 10px 比例）
# 源字体 27–49 MB，不进仓库：从 https://github.com/TakWolf/fusion-pixel-font/releases 下载
#   fusion-pixel-font-{12px-proportional,12px-monospaced,10px-proportional}-ttf-v*.zip
# 解压到 .tmp/fontwork/{fusion,fusion-12m,fusion-10p}/（或用 --src-12p= / --src-12m= / --src-10p= 指路）
node scripts/build-pixel-cjk-font.mjs
```

两个脚本都扫描 `src/simulator/**` 与 `index.html`（去注释，并按 `// i18n-ignore-prop` 等指令跳过不上界面的
工程记录），用 harfbuzz 子集化，写完再用 fontkit 回读自检——少一个汉字都会报出来并以非零码退出。
`tests/cjk-font-coverage.test.mjs` 会核对三套像素子集都盖住了界面渲染的每个字符。

## 来源

- Doto：`fonts.googleapis.com` 的 `latin` woff2。
- 缝合像素：TakWolf/fusion-pixel-font 发行包，按界面用字子集化。
- 许可文件用 `.md` 落盘：本机 DLP 会把写进项目目录的 `.txt` 许可文件加密成乱码，`.md` 不会；许可正文一字不改。

## 历史

早先只有等宽栈用到随包的 Sarasa UI SC，展示体与正文只把 `Barlow Condensed` / `Barlow` / `Roboto Mono`
写进字体栈而没有分发，Windows 上整站回落到 Microsoft YaHei UI。之后统一为自托管的 Barlow Condensed /
Barlow / Roboto Mono / Noto Sans SC 四套，再换成 Doto + 缝合像素 12px + Google Sans Flex + IBM Plex Mono +
Noto Sans SC 五套（取 Zeroth 官网的排版语言）。2026-12 删掉 Google Sans Flex 与 IBM Plex Mono，正文与标签
全部换成缝合像素（12px 比例 / 12px 等宽 / 10px 比例三套子集），Noto Sans SC 退为缺字兜底。
