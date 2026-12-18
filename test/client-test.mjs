// dsh-deepseek-monitor / test/client-test.mjs
//
// 浏览器半（lib/client.js）是手工打包的 CJS factory，没法直接 import。这里塞一个假的
// __ModuleLoader__ 把 factory 取出来，只对纯函数 moveInOrder（拖动排序的位次换算）做自检。
// 退出码 = 失败数（与仓库其它自检脚本一致）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "lib", "client.js"), "utf8");

let failures = 0;
const eq = (name, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`[OK]   ${name}`);
  } else {
    failures++;
    console.log(`[FAIL] ${name}\n       实际 ${a}\n       期望 ${e}`);
  }
};

// ── 取 factory ────────────────────────────────────────────────────────────
let factory = null;
const fakeWindow = {
  __ModuleLoader__: {
    load: (def) => {
      factory = def.factory;
    }
  }
};
const noop = () => null;
const reactStub = {
  // 返回可检查的元素描述，用来验证原生提醒弹窗的组件选择、文案与按钮接线。
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: Symbol("Fragment"),
  useState: () => [null, () => {}],
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useSyncExternalStore: () => ({}),
  createContext: () => ({})
};
const reactDomStub = { createPortal: noop };
const modalStub = function DshModal() {};
const buttonStub = function DshButton() {};
const primitivesStub = { Modal: modalStub, Button: buttonStub };

new Function("window", "document", "navigator", source)(fakeWindow, { body: null }, {});

if (typeof factory !== "function") {
  console.log("[FAIL] 没能从 client.js 取到 factory（bundle 结构变了？）");
  process.exit(1);
}

const mod = factory((id) => {
  if (id === "react") return reactStub;
  if (id === "react-dom") return reactDomStub;
  if (id === "@deepseek-ai/dsh-client-ui-primitives/client") return primitivesStub;
  throw new Error("unexpected client require: " + id);
});
const moveInOrder = mod.__moveInOrder;

if (typeof moveInOrder !== "function") {
  console.log("[FAIL] client.js 没有导出 __moveInOrder（拖动排序的自检钩子丢了）");
  process.exit(1);
}

eq(
  "bundle 仍导出 apply / inject",
  [typeof mod.apply, mod.inject],
  ["function", ["slots", "locale"]]
);

// ── moveInOrder：可见块的位次 → 完整 order 新顺序 ────────────────────────────
const all = () => true;
const A = ["a", "b", "c", "d"];

eq("右移：a → 位次 2", moveInOrder(A, all, "a", 2), ["b", "c", "a", "d"]);
eq("左移：d → 位次 0", moveInOrder(A, all, "d", 0), ["d", "a", "b", "c"]);
eq("移到末尾：a → 位次 3（= 其余可见项个数）", moveInOrder(A, all, "a", 3), ["b", "c", "d", "a"]);
eq("原位：c → 位次 2 不变", moveInOrder(A, all, "c", 2), A);
eq("越界钳制：b → 99 落到末尾", moveInOrder(A, all, "b", 99), ["a", "c", "d", "b"]);
eq("负数钳制：b → -3 落到开头", moveInOrder(A, all, "b", -3), ["b", "a", "c", "d"]);
eq("未知键：原样返回", moveInOrder(A, all, "zz", 1), A);
eq("非数组入参：返回空数组", moveInOrder(null, all, "a", 0), []);

// 隐藏项必须留在原有的相对位置：只在可见序列里 splice 的实现会把它挤走
const hiddenB = (k) => k !== "b";
eq("隐藏项保位：d → 位次 0（b 隐藏）", moveInOrder(A, hiddenB, "d", 0), ["d", "a", "b", "c"]);
eq("隐藏项保位：a → 末尾（b 隐藏）", moveInOrder(A, hiddenB, "a", 2), ["b", "c", "d", "a"]);

// 真实键位：面板隐藏「月 Token / 月费用」时，把「总费用」拖到最前
const ITEMS = ["balance", "dayTokens", "monthTokens", "dayCost", "monthCost", "totalCost", "totalTokens"];
const realVisible = (k) => k !== "monthTokens" && k !== "monthCost";
const expectedReal = ["totalCost", "balance", "dayTokens", "monthTokens", "dayCost", "monthCost", "totalTokens"];
eq("真实键位：totalCost → 位次 0（隐藏 month*）", moveInOrder(ITEMS, realVisible, "totalCost", 0), expectedReal);

// ── 判据自证：错误做法（只 splice 可见序列）必须与期望不同 ────────────────────
const naive = (order, key, target) => {
  const vis = order.filter((k) => realVisible(k));
  const rest = vis.filter((k) => k !== key);
  rest.splice(target, 0, key);
  return rest;
};
if (JSON.stringify(naive(ITEMS, "totalCost", 0)) === JSON.stringify(expectedReal)) {
  failures++;
  console.log("[FAIL] 判据无效：错误做法也算出了同一个结果，这条用例区分不出对错");
} else {
  console.log("[OK]   判据自证：错误做法（可见序列 splice）与期望不同");
}

// ── 余额不足提醒：阈值 / 静默 / 间隔 ────────────────────────────────────────
const shouldAlert = mod.__shouldAlertLowBalance;
const recovered = mod.__lowBalanceRecovered;
const H = 3600000;
const base = {
  enabled: true,
  balance: 4,
  threshold: 5,
  now: 1000 * H,
  mutedUntil: 0,
  lastShownAt: 0,
  intervalMin: 360
};

eq("低于阈值：该弹", shouldAlert({ ...base }), true);
eq("开关关闭：不弹", shouldAlert({ ...base, enabled: false }), false);
eq("余额等于阈值：不弹（>= 视为够用）", shouldAlert({ ...base, balance: 5 }), false);
eq("余额高于阈值：不弹", shouldAlert({ ...base, balance: 12.34 }), false);
eq("余额非数字：不弹", shouldAlert({ ...base, balance: "abc" }), false);
eq("余额为 null：不弹（别把 null 当 0）", shouldAlert({ ...base, balance: null }), false);
eq("余额为 undefined：不弹", shouldAlert({ ...base, balance: undefined }), false);
eq("余额是字符串数字：照常判（\"4\" 该弹）", shouldAlert({ ...base, balance: "4" }), true);
eq("阈值缺失：按默认 ¥5 判（4 元该弹）", shouldAlert({ ...base, threshold: undefined }), true);
eq("阈值缺失：按默认 ¥5 判（6 元不弹）", shouldAlert({ ...base, balance: 6, threshold: undefined }), false);
eq("「今天不再提醒」未到点：不弹", shouldAlert({ ...base, mutedUntil: base.now + 1 }), false);
eq("静默刚好到点：该弹", shouldAlert({ ...base, mutedUntil: base.now }), true);
eq("间隔内（1 小时前弹过 / 间隔 6 小时）：不弹", shouldAlert({ ...base, lastShownAt: base.now - H }), false);
eq("超过间隔（7 小时前弹过 / 间隔 6 小时）：该弹", shouldAlert({ ...base, lastShownAt: base.now - 7 * H }), true);
eq("间隔 0.5 小时：1 小时前弹过也该弹", shouldAlert({ ...base, intervalMin: 30, lastShownAt: base.now - H }), true);
eq(
  "间隔非法（0）：钳到最小 1 分钟 ⇒ 1 小时前弹过也弹",
  shouldAlert({ ...base, intervalMin: 0, lastShownAt: base.now - H }),
  true
);
eq(
  "间隔非数字：回退默认 6 小时 ⇒ 1 小时前弹过不弹",
  shouldAlert({ ...base, intervalMin: "abc", lastShownAt: base.now - H }),
  false
);
eq("now 非数字：不弹", shouldAlert({ ...base, now: undefined }), false);

eq("回升判据：余额 >= 阈值 为真", recovered(5, 5), true);
eq("回升判据：余额 < 阈值 为假", recovered(4.99, 5), false);
eq("回升判据：拿不到余额时视为已回升（只用于清静默记录）", recovered(null, 5), true);

// ── 侧边栏独立配置：老配置按头部推导，新配置用自己的一套 ─────────────────────
const itemsOf = mod.__sidebarItemsOf;
const orderOf = mod.__sidebarOrderOf;
const migrate = mod.__migrateCfg;

eq("无 sidebarItems：按头部开关推导", itemsOf({ order: ["a", "b", "c"], a: true, b: false, c: true }), ["a", "c"]);
eq("有 sidebarItems：原样返回", itemsOf({ sidebarItems: ["b"] }), ["b"]);
eq("无 sidebarOrder：跟随头部顺序", orderOf({ order: ["a", "b"] }), ["a", "b"]);
eq("有 sidebarOrder：用侧边栏自己的", orderOf({ order: ["a", "b"], sidebarOrder: ["b", "a"] }), ["b", "a"]);
eq("空 sidebarOrder：回退头部顺序", orderOf({ order: ["a"], sidebarOrder: [] }), ["a"]);

const migrated = migrate({ order: ["balance", "dayTokens"], balance: true, dayTokens: false });
eq("迁移：sidebarItems 继承头部开关", migrated.sidebarItems, ["balance"]);
eq("迁移：sidebarOrder 继承头部顺序", migrated.sidebarOrder, ["balance", "dayTokens"]);
eq(
  "迁移：显式空 sidebarItems 不被当成未配置",
  migrate({ order: ["balance"], balance: true, sidebarItems: [] }).sidebarItems,
  []
);
eq(
  "迁移：sidebarItems 里的未知键被剔除",
  migrate({ order: ["balance"], balance: true, sidebarItems: ["balance", "nope"] }).sidebarItems,
  ["balance"]
);
eq("迁移：sidebarOrder 里的未知键被剔除", migrate({ sidebarOrder: ["balance", "nope"] }).sidebarOrder, ["balance"]);
eq(
  "迁移：侧边栏开关独立，不动头部开关",
  migrate({ order: ["balance"], balance: true, sidebarItems: [] }).balance,
  true
);

// ── 余额合计：充值 + 赠送，赠送单独上色 ───────────────────────────────────
const parts = mod.__balanceParts;
eq("余额合计：100 + 50", parts({ balance: 100, bonusBalance: 50 }), { total: 150, bonus: 50 });
eq("余额合计：无赠送", parts({ balance: 30, bonusBalance: 0 }), { total: 30, bonus: 0 });
eq("余额合计：缺字段按 0", parts({}), { total: 0, bonus: 0 });
eq("余额合计：字符串金额可累加", parts({ balance: "12.5", bonusBalance: "2.5" }), { total: 15, bonus: 2.5 });

// ── 充值入口：DSH 内原生优先，失败或不可用时回退浏览器 ─────────────────────
const chooseTopUp = mod.__chooseTopUpEntry;
const startNativeTopUp = mod.__openNativeTopUp;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const openedInBrowser = [];
fakeWindow.open = (...args) => {
  openedInBrowser.push(args);
  return {};
};
let nativeRequested = 0;
eq(
  "充值路由：有 DSH 原生桥时默认走应用内原生页",
  chooseTopUp({ dshPlatform: { open() {}, close() {} } }, () => nativeRequested++),
  "native"
);
eq("…原生路由不提前打开浏览器", [nativeRequested, openedInBrowser.length], [1, 0]);
eq("充值路由：普通浏览器（无原生桥）直接走浏览器", chooseTopUp(fakeWindow, () => nativeRequested++), "browser");
eq(
  "…浏览器入口与原地址/参数一致",
  openedInBrowser,
  [["https://platform.deepseek.com/top_up", "_blank", "noopener,noreferrer"]]
);
eq(
  "充值路由：原生桥不完整（缺 close）视为不可用，走浏览器",
  chooseTopUp({ dshPlatform: { open() {} } }, () => nativeRequested++),
  "browser"
);
eq("…没有触发原生回调，浏览器再开一次", [nativeRequested, openedInBrowser.length], [1, 2]);

const viewport = { getBoundingClientRect: () => ({ x: 10.25, y: 48.5, width: 800, height: 600 }) };
const previousResizeObserver = fakeWindow.ResizeObserver;
let roCallback = null;
let observedTarget = null;
let disconnected = 0;
fakeWindow.ResizeObserver = class {
  constructor(callback) {
    roCallback = callback;
  }
  observe(target) {
    observedTarget = target;
  }
  disconnect() {
    disconnected++;
  }
};
let openedArgs = [];
let syncedBounds = [];
let closedCount = 0;
const bridgeOK = {
  open(page, bounds) {
    openedArgs.push([page, bounds]);
    return Promise.resolve();
  },
  setBounds(bounds) {
    syncedBounds.push(bounds);
    return Promise.resolve();
  },
  close() {
    closedCount++;
    return Promise.resolve();
  }
};
let events = [];
const sessionOK = startNativeTopUp(
  bridgeOK,
  viewport,
  () => events.push("ready"),
  () => events.push("failed")
);
eq("原生充值：固定请求 top-up 页并使用视口边界", openedArgs, [
  ["top-up", { x: 10.25, y: 48.5, width: 800, height: 600 }]
]);
eq("原生充值：ResizeObserver 只监听传入的视口", observedTarget, viewport);
await settle();
eq("原生充值：open 成功通知 ready，不触发浏览器回退", events, ["ready"]);
roCallback();
await settle();
eq("原生充值：视口变化同步新边界", syncedBounds, [{ x: 10.25, y: 48.5, width: 800, height: 600 }]);
sessionOK.dispose();
sessionOK.dispose();
eq("原生充值：退出只销毁一次并停止监听", [closedCount, disconnected], [1, 1]);

events = [];
closedCount = 0;
const sessionReject = startNativeTopUp(
  {
    open() {
      return Promise.reject(new Error("page load failed"));
    },
    setBounds() {
      return Promise.resolve();
    },
    close() {
      closedCount++;
      return Promise.resolve();
    }
  },
  viewport,
  () => events.push("ready"),
  () => events.push("failed")
);
await settle();
eq("原生充值：open 失败只通知 failed（调用方据此回退浏览器）", events, ["failed"]);
sessionReject.dispose();
eq("原生充值：失败外壳卸载时关闭原生桥", closedCount, 1);

events = [];
const sessionThrow = startNativeTopUp(
  {
    open() {
      throw new Error("IPC gone");
    },
    close() {
      return Promise.resolve();
    }
  },
  viewport,
  () => events.push("ready"),
  () => events.push("failed")
);
await settle();
eq("原生充值：open 同步抛错同样只通知一次 failed", events, ["failed"]);
sessionThrow.dispose();

events = [];
let boundsAttempts = 0;
const sessionBounds = startNativeTopUp(
  {
    open() {
      return Promise.resolve();
    },
    setBounds() {
      boundsAttempts++;
      return Promise.reject(new Error("bounds failed"));
    },
    close() {
      return Promise.resolve();
    }
  },
  viewport,
  () => events.push("ready"),
  () => events.push("failed")
);
await settle();
roCallback();
await settle();
roCallback();
await settle();
eq("原生充值：同步边界失败只回退一次，后续尺寸变化不再触发", [events, boundsAttempts], [["ready", "failed"], 1]);
sessionBounds.dispose();

events = [];
closedCount = 0;
let finishOpen;
const sessionPending = startNativeTopUp(
  {
    open() {
      return new Promise((resolve) => {
        finishOpen = resolve;
      });
    },
    close() {
      closedCount++;
      return Promise.resolve();
    }
  },
  viewport,
  () => events.push("ready"),
  () => events.push("failed")
);
sessionPending.dispose();
finishOpen();
await settle();
eq("原生充值：用户先返回后，迟到的 open 成功不再通知", [events, closedCount], [[], 1]);
fakeWindow.ResizeObserver = previousResizeObserver;

// ── 余额不足提醒：复用 DSH 原生 Modal / Button，不再自绘弹窗 ──────────────────
const buildAlert = mod.__buildLowBalanceAlert;
if (typeof buildAlert !== "function") {
  console.log("[FAIL] client.js 没有导出 __buildLowBalanceAlert（原生弹窗自检钩子丢了）");
  process.exit(1);
}
const calls = [];
const trKeys = (key) => `t:${key}`;
const alertEl = buildAlert({
  tr: trKeys,
  balance: "12.5",
  threshold: 5,
  onTopUp: () => calls.push("topup"),
  onMuteToday: () => calls.push("mute"),
  onClose: () => calls.push("close")
});
eq("提醒弹窗使用 DSH 原生 Modal", alertEl.type, modalStub);
eq("原生 Modal：默认打开、标题与关闭无障碍文案走本地化",
  [alertEl.props.open, alertEl.props.title, alertEl.props.closeLabel],
  [true, "t:alert.title", "t:alert.closeLabel"]);
eq("原生 Modal：description 展示当前余额与提醒阈值（字符串金额按数值格式化）",
  alertEl.props.description, "t:alert.balance ¥12.50　·　t:alert.threshold ¥5.00");
alertEl.props.onClose();
eq("原生 Modal：右上角关闭 / 遮罩 / Esc 统一走 onClose", calls, ["close"]);
calls.length = 0;
const alertFooter = alertEl.props.footer;
eq("原生 Modal：footer 是 React Fragment，内含三个 DSH 原生 Button",
  [alertFooter && alertFooter.type === reactStub.Fragment, alertFooter.children.map((b) => b && b.type === buttonStub)],
  [true, [true, true, true]]);
const alertButtons = alertFooter.children;
eq("原生按钮：两个次级动作用 outline，主操作去充值在最后用 primary",
  alertButtons.map((b) => [b.props.variant, b.children.join("")]),
  [["outline", "t:alert.muteToday"], ["outline", "t:alert.close"], ["primary", "t:alert.topup"]]);
alertButtons.forEach((b) => b.props.onClick());
eq("原生按钮接线：今天不再提醒 / 知道了 / 去充值 各自触发回调一次", calls, ["mute", "close", "topup"]);

// ── 主题令牌：DSH 0.2 把一批 --dsw-* 变量改名，旧版仍要用旧名 ────────────────
// 规则：新名在前、旧名作为二级兜底（var(新, var(旧, ...))），两种宿主都能取到主题色；
// 兜底值不许再写死深色，否则浅色主题会静默降级成黑底（issue #1）。
const TOKEN_PAIRS = [
  ["--dsw-alias-bg-layer-2", "--dsw-alias-fill-l2"],
  ["--dsw-alias-bg-layer-3", "--dsw-alias-fill-l3"],
  ["--dsw-alias-brand-primary", "--dsw-alias-accent"],
  ["--dsw-alias-state-error-primary", "--dsw-alias-danger"],
  ["--dsw-alias-state-success-primary", "--dsw-alias-success"],
  ["--dsw-static-neutral-00", "--dsw-static-neutral-0"]
];
for (const [next, legacy] of TOKEN_PAIRS) {
  const all = (source.match(new RegExp("var\\(" + legacy + "[,)]", "g")) || []).length;
  const chained = (source.match(new RegExp("var\\(" + next + ", var\\(" + legacy + "[,)]", "g")) || []).length;
  eq("令牌兼容：" + legacy + " 只作为 " + next + " 的兜底", all, chained);
}
eq(
  "主题变量不再写死深色兜底",
  /var\(--dsw-[a-z0-9-]+, #[0-9a-fA-F]{3,6}\)/.test(source),
  false
);
for (const fontToken of ["--dsw-font-xs-strong-13", "--dsw-font-xs-13", "--dsw-font-xxs-12", "--dsw-font-xxxs-11"]) {
  eq("字体令牌有兜底：" + fontToken, new RegExp("var\\(" + fontToken + ", ").test(source), true);
}

console.log(failures === 0 ? "[OK] client 自检通过" : `[FAIL] ${failures} 项`);
process.exit(failures);
