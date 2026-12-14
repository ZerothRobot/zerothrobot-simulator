// Copyright (c) 2026-2027 zh
// 内容：根据施力箭头的屏幕坐标和可见控件边界放置拖拽读数。

const obstacles = [
  ".top-bar", ".robot-rail", ".hud-row", "#hudIcons", "#lensPanel", "#hudLens",
  "#leftJoystick", "#rightJoystick", "#setupTabs", "#transport", "#dock", "#setupDrawer",
];

export function placeDragReadout(readout, bounds, tip) {
  const { width, height } = readout.getBoundingClientRect();
  const x = bounds.left + (tip.x * .5 + .5) * bounds.width;
  const y = bounds.top + (-tip.y * .5 + .5) * bounds.height;
  const boxes = new Map(obstacles.map(selector => [selector, document.querySelector(selector)?.getBoundingClientRect()]));
  const controls = [...boxes.values()].filter(rect => rect?.width && rect.height);
  const clampX = left => Math.max(bounds.left + 8, Math.min(left, bounds.right - width - 8));
  const clampY = top => Math.max(bounds.top + 6, Math.min(top, bounds.bottom - height - 6));
  const center = clampX(x - width / 2);
  const middle = clampY(y - height / 2);
  // 先尝试箭头两侧，再尝试上下方。边缘空间不足时沿控件边界寻找空位。
  const candidates = [
    [x + 14, middle], [x - width - 14, middle],
    [center, clampY(y - height - 14)], [center, clampY(y + 14)],
    ...controls.flatMap(rect => [[center, rect.bottom + 4], [center, rect.top - height - 4]]),
  ];
  // 手机优先使用主控下方或两摇杆之间的空位，避免读数覆盖被抓取的机身。
  const tabs = boxes.get("#setupTabs");
  if (tabs?.height) {
    const top = Math.max(boxes.get(".hud-row").bottom, boxes.get("#lensPanel").bottom) + 6;
    const bottom = tabs.top - height - 8;
    candidates.unshift([bounds.left + (bounds.width - width) / 2, bounds.height <= 480 ? bottom : top]);
  }
  const [left, top] = candidates.find(([l, t]) =>
    l === clampX(l) && t === clampY(t) && controls.every(rect =>
      l + width <= rect.left || l >= rect.right || t + height <= rect.top || t >= rect.bottom
    )
  ) ?? [center, middle];
  readout.style.left = `${left - bounds.left}px`;
  readout.style.top = `${top - bounds.top}px`;
}
