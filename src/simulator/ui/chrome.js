// 顶栏 / 主控条 / HUD 的跨断点重排。
// 桌面端把「开始 / 复位」「输入」「物理透镜」收进底部主控条，画质并入「场景」页签。
// 窄屏保留顶部主题开关，低频显示功能收进「更多」。
// 纯 DOM 搬移：断点由调用方给（desktop()），组件自己不订阅媒体查询。

import { tr } from "../i18n.js";

export function createChrome({ $, desktop }) {
  const ICON_ORDER = ["hudTheme", "hudLang", "hudFullscreen", "hudSound"];
  // [节点 id, 菜单里显示的短标签]：菜单是图标网格，标签走 CSS attr(data-label)。
  // 主题与物理透镜在两种断点下都有一级入口，不在「更多」中重复出现。
  const MENU_ITEMS = [
    ["hudLang", tr("语言")], ["hudSound", tr("声音")],
    ["hudFullscreen", tr("全屏")], ["topManual", tr("说明")],
  ];

  const layout = () => {
    const wide = desktop();
    const status = document.querySelector(".top-status");
    const icons = $("hudIcons");
    const manual = $("topManual");
    const gh = document.querySelector(".gh-link");
    const inputPill = document.querySelector(".hud-bl");
    const lensPill = document.querySelector(".hud-br");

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
      $("transport").append(inputPill, lensPill, $("start"), $("reset"));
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

    // 窄屏：开始与复位并列在左上台面；场景只在「场景」页签选择。
    hudRow?.prepend($("start"), $("reset"));
    for (const node of [icons, inputPill, lensPill]) $("scene").insertBefore(node, $("osd"));
    menu.replaceChildren();
    for (const [node, text] of menuNodes) {
      node.dataset.label = text;
      menu.append(node);
    }
    // 主题是一级操作，移动端也留在顶栏，不收进「更多」。
    const theme = $("hudTheme");
    if (theme) { delete theme.dataset.label; icons.insertBefore(theme, moreButton); }
    // GitHub 常驻图标行第一层（紧挨「更多」）：它挤不进菜单，也就不会被别的图标挤掉。
    if (gh) { delete gh.dataset.label; icons.insertBefore(gh, moreButton); }
    if (quality) menu.append(quality);
  };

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
