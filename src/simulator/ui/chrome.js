// 顶栏 / 主控条 / HUD 的跨断点重排。
// 桌面端把「开始 / 复位」和「输入」「视角」收进底部主控条，
// 把图标组、操作说明、GitHub 并进右上状态簇，画质并进「场景」页签；
// 窄屏反过来做减法：顶栏只留品牌 + 三个下拉（把 20% 的屏幕还给舞台），
// 「开始 / 暂停」回到舞台左上浮层，低频操作（透镜 / 主题 / 截图 / 声音 / 全屏 /
// 复位 / 说明 / 画质）收进右上角的「更多」菜单；右上图标行只留复位 / GitHub / 更多
// —— GitHub 是这个站的目的（宣传 + 生态），常驻第一层，不许被别的图标挤进菜单。
// 纯 DOM 搬移：断点由调用方给（desktop()），组件自己不订阅媒体查询。

import { tr } from "../i18n.js";

export function createChrome({ $, desktop }) {
  const ICON_ORDER = ["hudLens", "hudTheme", "hudLang", "hudScreenshot", "hudFullscreen", "hudSound"];
  // [节点 id, 菜单里显示的短标签]：菜单是图标网格，标签走 CSS attr(data-label)。
  const MENU_ITEMS = [
    ["hudLens", tr("透镜")], ["hudTheme", tr("主题")], ["hudLang", tr("语言")], ["hudScreenshot", tr("截图")], ["hudSound", tr("声音")],
    ["hudFullscreen", tr("全屏")], ["reset", tr("复位")], ["topManual", tr("说明")],
  ];

  const layout = () => {
    const wide = desktop();
    const status = document.querySelector(".top-status");
    const icons = $("hudIcons");
    const manual = $("topManual");
    const gh = document.querySelector(".gh-link");
    const inputPill = document.querySelector(".hud-bl");
    const viewPill = document.querySelector(".hud-br");
    const scenePill = document.querySelector(".scene-quick");
    const quality = document.querySelector(".quality-control");
    const menu = $("moreMenu");
    const moreButton = $("moreButton");
    const hudRow = document.querySelector(".hud-tl .hud-row");
    if (!icons || !menu || !moreButton) return;

    // 先把节点全部取到手再清空菜单：layout() 会被多次调用（加载、切换对比模式、
    // 断点变化），清空之后再用 $(id) 查就已经不在文档里，节点会永久丢失。
    const menuNodes = MENU_ITEMS
      .map(([id, text]) => [$(id), text])
      .filter(([node]) => Boolean(node));


    if (wide) {
      $("transport").append(inputPill, viewPill, $("start"), $("reset"));
      inputPill.append(scenePill);
      // 图标按原始顺序回到图标行（更多按钮留在末尾，桌面端 CSS 隐藏）。
      for (const id of ICON_ORDER) icons.insertBefore($(id), moreButton);
      icons.append(manual, gh);
      status.append(icons);
      $("qualitySlot").append(quality);
      menu.replaceChildren();
      menu.hidden = true;
      moreButton.setAttribute("aria-expanded", "false");
      return;
    }

    // 窄屏：场景下拉并进顶栏配置行；开始按钮回到左上浮层（和进球 / 速度同一行）。
    $("topSelectors").append(scenePill);
    hudRow?.prepend($("start"));
    for (const node of [icons, inputPill, viewPill]) $("scene").insertBefore(node, $("osd"));
    menu.replaceChildren();
    for (const [node, text] of menuNodes) {
      node.dataset.label = text;
      menu.append(node);
    }
    // GitHub 常驻图标行第一层（紧挨「更多」）：它挤不进菜单，也就不会被别的图标挤掉。
    if (gh) { delete gh.dataset.label; icons.insertBefore(gh, moreButton); }
    if (quality) menu.append(quality);
  };

  // 图标行的复位只是「更多」菜单里那颗真按钮的入口：复位高频，行里和菜单里各留一个（冗余是故意的）。
  // 真按钮自己管禁用态（加载中 / 切换策略时），入口跟着它的 disabled 属性走，别在加载期看着亮却点不动。
  const hudReset = $("hudReset");
  const resetButton = $("reset");
  if (hudReset && resetButton) {
    hudReset.disabled = resetButton.disabled;
    hudReset.addEventListener("click", () => resetButton.click());
    new MutationObserver(() => { hudReset.disabled = resetButton.disabled; })
      .observe(resetButton, { attributes: true, attributeFilter: ["disabled"] });
  }

  // 「更多」菜单：点按钮开合，点外面或按 Esc 收起；点菜单里的按钮后自动收起。
  const setMenu = (open) => {
    const menu = $("moreMenu");
    const moreButton = $("moreButton");
    if (!menu || !moreButton) return;
    menu.hidden = !open;
    moreButton.setAttribute("aria-expanded", String(open));
  };
  const isMenuOpen = () => Boolean($("moreMenu")) && !$("moreMenu").hidden;
  $("moreButton")?.addEventListener("click", (event) => {
    event.stopPropagation();
    setMenu(!isMenuOpen());
  });
  $("moreMenu")?.addEventListener("click", (event) => {
    if (event.target.closest?.("button, a")) setMenu(false);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!isMenuOpen()) return;
    if ($("moreMenu").contains(event.target) || $("moreButton").contains(event.target)) return;
    setMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isMenuOpen()) setMenu(false);
  });

  return { layout, closeMenu: () => setMenu(false) };
}
