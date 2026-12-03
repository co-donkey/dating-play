---
name: 0元打球 欢迎页 Splash 设计系统
description: "0元打球微信小程序首页欢迎页（splash）的设计系统：配色、字体、组件规格与无障碍规范。由 ui-ux-pro-max --design-system 生成，是 pages/index/index.wxss 中 .splash-* 样式的唯一依据。"
---

# 0元打球 — Splash 设计系统

> 风格：**Vibrant & Block-based**（活力红 + 块面几何）
> 生成方式：`python scripts/search.py "sports basketball app community free" --design-system -p "零元打球"`
> 落点：`pages/index/index.wxml` + `pages/index/index.wxss` 的 `.splash*` 段

## 产品定位

- **名称**：0元打球（0 元打球）
- **一句话**：身边球场、场馆与球搭子，一图全找到
- **核心心智**：「0 元」= 免费球场，降低打球成本
- **形态**：微信小程序（地图驱动 + 微信云开发）
- **用户**：C 端球友；来球前找场地、找人、顺便共建球场

## 结构（Hero-Centric）

```
splash (整屏 fixed)
├── splash-hero            红色品牌区
│   ├── splash-city-picker  城市定位胶囊
│   ├── splash-brand        「0元」大字 + 「打球」
│   └── splash-title        价值主张 / 欢迎语
└── splash-body            浅色功能区（可滚动）
    ├── splash-features     2×2 功能卡片网格
    ├── splash-avatar-wrap  头像 / 注册入口
    ├── splash-tip          定位状态提示
    ├── splash-enter        主 CTA
    └── splash-enter-sub    降低注册门槛的副文案
```

## 配色

| Token | 值 | 用途 |
| --- | --- | --- |
| `--color-primary` | `#DC2626` | 品牌红：顶部品牌区、CTA、功能图标（免费球场） |
| `--color-on-primary` | `#FFFFFF` | 红底上的文字 |
| `--color-accent` | `#DC2626` | CTA |
| `--color-background` | `#FEF2F2` | 浅色功能区底 |
| `--color-foreground` | `#7F1D1D` | 功能卡片标题（深红） |
| `--color-card` | `#FFFFFF` | 功能卡片底 |
| `--color-muted-foreground` | `#64748B` | 功能卡片副文案 |
| `--color-border` | `#FECACA` | 卡片描边（装饰性） |
| `--color-accent-2` | `#1D4ED8` | 找球搭子图标 |
| `--color-accent-3` | `#B45309` | 训练场馆图标 |
| `--color-accent-4` | `#059669` | 随手标注图标 |

### 无障碍对比度（已实测）

| 组合 | 比值 | WCAG |
| --- | --- | --- |
| 白字 / `#DC2626`（品牌、CTA、城市胶囊） | 4.83:1 | AA 通过 |
| `#7F1D1D` / 白（卡片标题） | 10.02:1 | AAA |
| `#64748B` / 白（卡片副文案） | 4.76:1 | AA 通过 |
| `#991B1B` / `#FEF2F2`（提示、副文案） | 7.60:1 | AAA |

**已修问题**：标题原用 `rgba(255,255,255,.92)`，与 `#DC2626` 合成后仅 **4.28:1**，未达 AA。改为实心 `#FFFFFF`（4.83:1）。

## 字体

小程序无法加载 Google Fonts（`Bebas Neue` 无 CJK 字形），故：

- **品牌大字**：`font-weight: 800`，系统字栈 `-apple-system / PingFang SC / Microsoft YaHei`
- **字号阶梯**（rpx）：品牌 `116` → 欢迎语 `34` → 标题 `25` → 卡片标题 `25` → 卡片副文案 `19` → CTA `30` → 辅助 `20–21`
- 品牌「0」用 `letter-spacing: -5rpx` + `line-height: .86` 收紧，视觉更紧实

## 垂直布局预算（rpx）

| 区域 | 高度 |
| --- | --- |
| hero（红区） | 358 |
| body（浅色区） | 892 |
| **合计** | **1250** |

| 屏幕 | 可用高度 | 结果 |
| --- | --- | --- |
| iPhone SE (568pt) | 1136 | 溢出 114rpx → `.splash-body` 可滚动 |
| iPhone 8 (667pt) | 1334 | 完整显示 |
| Android 360×640dp | 1280 | 完整显示 |
| iPhone 14 Pro | 1704 | 完整显示 |

`.splash-body` 设了 `overflow-y: auto`，任何屏幕下 CTA 都可达。

## 几何装饰

- **斜切块面**：`.splash-hero::after`，`rotate(-5deg)`，`z-index: 1`
  - 标题/品牌 `z-index: 2`，始终在切边之上
  - 标题 `margin-bottom: 28rpx`，与切边留安全距离
- **装饰圆**：`.splash-hero-dot`，`rgba(255,255,255,.08)`，纯装饰不承载信息

## 功能图标

**纯 CSS 几何图形**，不依赖 emoji、不依赖位图资源：

| 功能 | 图形 | 实现 |
| --- | --- | --- |
| 免费球场 | 定位图钉 | `.fi-pin` 圆点 + 光晕 |
| 找球搭子 | 双人形 | 两个 `.fi-person`（圆头 + `::after` 梯形身） |
| 训练场馆 | 篮球框 | `.fi-hoop` 底部开放圆角矩形 |
| 随手标注 | 加号 | `.fi-plus` 两条 `::before/::after` 横竖条 |

> 微信小程序无 Phosphor/Heroicons 组件库，故不用 Phosphor 图标。
> 规则「No emoji as icons」「图标风格统一」已遵守：4 个图标同为纯白描边几何，同一 48rpx 圆角方块容器。

## 交互

- CTA 按下反馈：仅变背景色 + 阴影 + `scale(.98)`，不改变布局边界，避免点击位移抖动
- 过渡 200ms（设计系统要求 150–300ms）
- `@media (prefers-reduced-motion: reduce)`：去掉位移与阴影过渡
- 触摸目标：CTA 高 84rpx（≈42px），头像 104rpx，均远超 24px WCAG 下限
- 原有行为全部保留：头像点击进入、昵称点击、导航菜单、游客进入、注册入口

## 遗留 / 待确认

- 小程序不支持 `gap` 于部分旧基础库；如需兼容旧版微信，将 `gap` 换成 margin 方案。
- 深色模式未做：当前只有浅色一版；小程序可监听 `themeChanged`（`wx.onThemeChange`）切换。

## 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-03 | 初版：原渐变蓝绿 splash（`linear-gradient(160deg,#0ea5e9,#16a34a)`）重设计为红块面风格；新增四大功能卡片；修复标题对比度与切边压字问题 |
| 2026-12-03 | CTA 副文案按 `hasProfile` 区分：已注册「继续查看附近球场与搭子」/ 未注册「免注册 · 游客也能先逛逛」 |
