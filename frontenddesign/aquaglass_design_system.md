---
name: "AquaGlass"
description: "A translucent, water-drop blue glassmorphic design system built around luminous cerulean surfaces, crisp specular edges, and fluid click-ripple interactions."
---

## Overview

AquaGlass is a light-mode, glassmorphic design system inspired by sunlit water droplets and clear cerulean pools. It pairs airy, high-legibility content surfaces with a signature translucent blue floating toolbar (`backdrop-blur`) that responds to every click with tactile water-droplet ripples.

Designed for modern desktop web experiences, AquaGlass balances calm visual clarity with playful, physical micro-interactions—inviting users to explore content through refracted blue glass, soft specular highlights, and clean geometric typography.

## Colors

The palette is anchored in a clear cerulean **Primary** (`#006194`) with luminous sky-blue highlights (`#54B3F8`) and cool-tinted neutral surfaces (`#F7F9FF`) that keep text effortlessly readable behind translucent glass layers.

- **Primary & Primary Container:** Deep ocean and sunlit azure tones used for primary actions, active toolbar states, and focus rings.
- **Water Highlight & Water Mist:** Generic accent tokens for specular glass borders, droplet ripple rings, and subtle translucent blue washes.
- **Surface Hierarchy:** Cool-white and pale ice-blue container tiers (`surface-container-lowest` through `surface-container-highest`) create gentle tonal separation without heavy dividers.

```yaml
colors:
  water-highlight: "#54B3F8"
  water-mist: "#CCE5FF"
  light:
    primary: "#006194"
    on-primary: "#FFFFFF"
    primary-container: "#007BB9"
    on-primary-container: "#FDFCFF"
    secondary: "#43617C"
    on-secondary: "#FFFFFF"
    secondary-container: "#C1E0FF"
    on-secondary-container: "#45647F"
    tertiary: "#894D00"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#AC6200"
    on-tertiary-container: "#FFFBFF"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#F7F9FF"
    on-background: "#181C20"
    surface: "#F7F9FF"
    surface-dim: "#D7DAE0"
    surface-bright: "#F7F9FF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F1F4FA"
    surface-container: "#EBEEF4"
    surface-container-high: "#E5E8EE"
    surface-container-highest: "#DFE3E8"
    on-surface: "#181C20"
    surface-variant: "#DBE3EE"
    on-surface-variant: "#3F4850"
    outline: "#707881"
    outline-variant: "#BFC7D2"
    inverse-surface: "#2D3135"
    inverse-on-surface: "#EEF1F7"
    inverse-primary: "#93CCFF"
    shadow: "#000000"
    scrim: "#000000"
  dark:
    primary: "#93CCFF"
    on-primary: "#003351"
    primary-container: "#3198DC"
    on-primary-container: "#001524"
    secondary: "#ABCAE9"
    on-secondary: "#11334B"
    secondary-container: "#2D4C66"
    on-secondary-container: "#9DBCDA"
    tertiary: "#FFB875"
    on-tertiary: "#4B2800"
    tertiary-container: "#D07D1C"
    on-tertiary-container: "#210E00"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#101418"
    on-background: "#DFE3E8"
    surface: "#101418"
    surface-dim: "#101418"
    surface-bright: "#353A3E"
    surface-container-lowest: "#0A0F13"
    surface-container-low: "#181C20"
    surface-container: "#1C2024"
    surface-container-high: "#262A2F"
    surface-container-highest: "#31353A"
    on-surface: "#DFE3E8"
    surface-variant: "#3F4850"
    on-surface-variant: "#BFC7D2"
    outline: "#89929B"
    outline-variant: "#3F4850"
    inverse-surface: "#DFE3E8"
    inverse-on-surface: "#2D3135"
    inverse-primary: "#006398"
    shadow: "#000000"
    scrim: "#000000"
```

## Typography

**Wix Madefor Display** brings crisp geometric clarity to display and section headings, paired with **Instrument Sans** for clean, open body copy and **Source Code Pro** for technical readouts and numeric telemetry.

```yaml
typography:
  display-lg:
    fontFamily: "Wix Madefor Display"
    fontSize: 48px
    fontWeight: 700
    lineHeight: 56px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Wix Madefor Display"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 38px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Wix Madefor Display"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 44px
    letterSpacing: -0.25px
  headline-lg-mobile:
    fontFamily: "Wix Madefor Display"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.2px
  headline-md:
    fontFamily: "Wix Madefor Display"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 30px
    letterSpacing: 0px
  title-lg:
    fontFamily: "Wix Madefor Display"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: 0px
  title-md:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Instrument Sans"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  body-md:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Instrument Sans"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Instrument Sans"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  mono-sm:
    fontFamily: "Source Code Pro"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop layouts use a **12-column Fixed-Max-Width Grid** (`1200px` max width) with `24px` gutters and generous `48px` vertical section rhythm. A floating translucent blue toolbar sits pinned at the top with `16px`–`24px` breathing room, keeping the hero and content cards unobstructed. On smaller viewports (`<768px`), grids collapse to a single fluid column with `16px` page margins.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 48px
  page-margin: 24px
```

## Elevation & Depth

Depth is conveyed through **Glassmorphism** and **Ambient Tinted Shadows**:

- **Translucent Blue Toolbar:** Uses semi-transparent cerulean tints (`primary-container` / `water-mist` at low opacity) with `backdrop-blur-md`, a crisp `1px` specular top/outer border, and a soft cerulean-tinted drop shadow so the bar floats like a lens of water over the page.
- **Content Cards:** Sit on `surface-container-lowest` (`#FFFFFF`) with subtle `outline-variant` borders and diffused low-opacity shadows, creating clear figure-ground separation against `surface` (`#F7F9FF`).

## Shapes

Shapes are fluid and rounded like water droplets—pill capsules (`full`) for the floating toolbar, navigation items, and primary buttons, paired with smooth `lg` (`16px`) and `xl` (`24px`) corners on cards and media containers.

```yaml
rounded:
  sm: 6px
  DEFAULT: 10px
  md: 14px
  lg: 18px
  xl: 24px
  full: 9999px
```

## Motion & Micro-interaction

Motion feels liquid and responsive. Toolbar items and buttons react immediately (`120ms`), while click-triggered water droplets expand outward with a smooth decelerating curve (`550ms`) and fade cleanly without causing layout shifts.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  droplet-ripple:
    duration: 550ms
    delay: 0ms
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Calm, lucid, and tactile—short phrases that describe what the interface does without marketing buzzwords.
- **Capitalisation:** Sentence case for headings, body copy, and descriptions; concise title or verb-led labels for toolbar actions and buttons.
- **Button and action labels:** Action-oriented verbs (`Explore Ripples`, `Reset Surface`, `Inspect Layer`).
- **Numbers & units:** Tabular numerals (`tabular-nums`) for optical metrics, opacity percentages, and ripple counts.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
