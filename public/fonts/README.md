# 自托管字体

字体角色与 Zeroth 官网一致：Doto 点阵展示标题、Google Sans Flex 平滑正文与按钮、IBM Plex Mono 等宽标签和读数。
中文由 Noto Sans SC 与系统字体承接；缝合像素保留为展示标题的中文兜底。全部字体随包分发，运行时不依赖字体 CDN。

| 家族 | 用途 | 字重 | 体积 | 许可 |
| --- | --- | --- | --- | --- |
| Doto | 展示标题中的拉丁字母与数字 | 可变 100–900 | 5 KB | OFL-1.1（`doto/OFL.md`） |
| Google Sans Flex | 正文、按钮与选项中的拉丁字母 | 可变 400–900 | 137 KB | OFL-1.1（`google-sans-flex/OFL.md`） |
| IBM Plex Mono | 标签与读数中的拉丁字母和数字 | 400、500、600 | 45 KB | OFL-1.1（`ibm-plex-mono/OFL.md`） |
| 缝合像素三套 | 中文展示标题与历史点阵组件 | 单字面 | 75 KB | OFL-1.1（`fusion-pixel/OFL.md`） |
| Noto Sans SC | 中文正文与缺字兜底 | 400–800 | 411 KB | OFL-1.1（`noto-sans-sc/OFL.txt`） |

合计约 673 KB。拉丁字体使用 Google Fonts 的 `latin` 子集；汉字字体按界面用字裁剪，
清单见各自的 `characters-*.md` / `characters.md`。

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

## 品牌同步

2026-12 按 Zeroth 官网实际样式表恢复 Google Sans Flex 与 IBM Plex Mono，并保留 Doto 展示标题。
正文不再强制像素化，以改善小字号、长文案和移动端的阅读体验。
