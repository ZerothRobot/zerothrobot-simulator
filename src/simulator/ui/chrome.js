// 顶栏 / 主控条 / HUD 的跨断点重排。
// 桌面端把「开始 / 复位」「物理透镜」收进底部主控条，画质并入「场景」页签。
// 窄屏保留顶部主题、语言与 GitHub，仿真辅助功能收进「更多」。
// 纯 DOM 搬移：断点由调用方给（desktop()），组件自己不订阅媒体查询。

import { tr } from "../i18n.js";

export function createChrome({ $, desktop }) {
  const ICON_ORDER = ["hudTheme", "hudLang", "hudFullscreen", "hudSound"];
  // [节点 id, 菜单里显示的短标签]：菜单是图标网格，标签走 CSS attr(data-label)。
  // 主题、语言、GitHub 与物理透镜保留一级入口；比分和速度只在「更多」中占用空间。
  const MENU_ITEMS = [
    ["hudSound", tr("声音")], ["hudFullscreen", tr("全屏")],
    ["topManual", tr("说明")], ["speedChip", tr("速度")], ["scoreBoard", tr("比分")],
  ];

  const layout = () => {
    const wide = desktop();
    const status = document.querySelector(".top-status");
    const icons = $("hudIcons");
    const manual = $("topManual");
    const gh = document.querySelector(".gh-link");
    $("motionHud").open = false;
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
      hudRow?.append($("scoreBoard"), $("speedChip"));
      $("transport").append(lensPill, $("start"), $("reset"));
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

    // 窄屏：开始与复位在左上，全局常用入口在右上，辅助功能收进「更多」。
    hudRow?.prepend($("start"), $("reset"));
    for (const node of [icons, lensPill]) $("scene").insertBefore(node, $("setupTabs"));
    menu.replaceChildren();
    for (const [node, text] of menuNodes) {
      node.dataset.label = text;
      menu.append(node);
    }
    for (const id of ["hudTheme", "hudLang"]) {
      const button = $(id);
      if (button) { delete button.dataset.label; icons.insertBefore(button, moreButton); }
    }
    // GitHub 常驻图标行第一层（紧挨「更多」）：它挤不进菜单，也就不会被别的图标挤掉。
    if (gh) { delete gh.dataset.label; icons.insertBefore(gh, moreButton); }
    if (quality) menu.append(quality);
  };

  // 选择动作或按 Esc 后将键盘焦点交还菜单按钮，外部点击保持原目标。
  const picker = $("motionHud");
  const closePicker = () => {
    picker.open = false;
    $("motionToggle").focus({ preventScroll: true });
  };
  $("motionList").addEventListener("click", (event) => {
    if (event.target.closest("[data-motion]")) closePicker();
  }, true);
  picker.addEventListener("toggle", () => {
    if (picker.open) picker.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  });
  document.addEventListener("focusin", (event) => {
    if (picker.open && !picker.contains(event.target)) picker.open = false;
  });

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
    if (picker.open && !picker.contains(event.target)) picker.open = false;
    if (!isMenuOpen()) return;
    if ($("moreMenu").contains(event.target) || $("moreButton").contains(event.target)) return;
    setMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (picker.open) {
      event.preventDefault();
      closePicker();
    }
    if (isMenuOpen()) setMenu(false);
  });

  return { layout, closeMenu: () => setMenu(false) };
}
