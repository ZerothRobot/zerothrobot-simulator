// 左侧机型轨 + 左下策略选择的展示组件。
// 纯展示：状态由调用方通过 state() 现取，点击通过回调上抛，组件自己不碰仿真与路由。

import { tr } from "../i18n.js";

export function createRail({ $, robots, policies, policiesForRobot, state, heightOf, onSelectRobot, onSelectPolicy }) {
  // 身高优先用模型实测值；没加载过的机器人用配置里的实测身高，最后才退回生成高度。
  const heightText = (key, robot) => `${(heightOf?.(key) ?? robot.standingHeight ?? robot.height).toFixed(2)} m`;

  // 机型轨：一行一项，机型名 + 规格（自由度 / 身高）。
  const buildRobotList = () => {
    const list = $("robotList");
    if (!list) return;
    list.replaceChildren(...Object.entries(robots).map(([key, robot]) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "rail-item";
      item.dataset.robot = key;
      // 不挂 title：卡片上已经写着「Bridge 21 自由度 · 0.87 m」，悬停再弹一遍只是噪音。
      const name = document.createElement("b");
      name.textContent = robot.label ?? robot.name;
      const spec = document.createElement("i");
      spec.textContent = tr("{0} 自由度 · {1}", robot.jointNames.length, heightText(key, robot));
      item.append(name, spec);
      item.onclick = () => {
        if (key === state().robotKey) return;
        onSelectRobot(key);
      };
      return item;
    }));
  };

  let policyListRobot = null;
  const sync = () => {
    const { robotKey, policyKey, policy } = state();
    const robot = robots[robotKey];
    const robotList = $("robotList");
    if (!robot || !robotList) return;
    $("railHeadline").textContent = robot.label ?? robot.name;
    $("railRobotMeta").textContent = tr("{0} 自由度 · 身高 {1}", robot.jointNames.length, heightText(robotKey, robot));
    for (const item of robotList.children) {
      const key = item.dataset.robot;
      const on = key === robotKey;
      item.classList.toggle("sel", on);
      item.setAttribute("aria-pressed", String(on));
      // 机型轨里的规格行跟着实测身高刷新：列表是启动时建的，那时还没有实测值。
      const entry = robots[key];
      const spec = item.querySelector("i");
      if (entry && spec) spec.textContent = tr("{0} 自由度 · {1}", entry.jointNames.length, heightText(key, entry));
    }
    if (!policy) return;
    // 策略列表只在换机器人时重建：每次切换都重建会把列表的滚动位置打回顶部。
    const list = $("policyList");
    if (policyListRobot !== robotKey) {
      policyListRobot = robotKey;
      const entries = policiesForRobot(policies, robotKey);
      $("railPolicyCount").textContent = tr("{0} 项", entries.length);
      list.replaceChildren(...entries.map(([key, entry]) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "rail-item";
        item.dataset.policy = key;
        item.textContent = entry.label ?? entry.name;
        // 不挂 title：entry.note 是训练 / 选型工程记录，悬停弹出来对体验没用。
        item.onclick = () => {
          if (key === state().policyKey) return;
          onSelectPolicy(key);
        };
        return item;
      }));
    }
    for (const item of list.children) {
      const on = item.dataset.policy === policyKey;
      item.classList.toggle("sel", on);
      item.setAttribute("aria-pressed", String(on));
    }
  };

  return { buildRobotList, sync };
}
