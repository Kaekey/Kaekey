# Kaekey design guidelines

[User guide](README.md) · [Development guide](docs/development.md)

Keep the keyboard and its measurements easy to read. Use the same visual language in the web app, desktop app and [homepage](site/index.html). The 変 mark, 変えキー wordmark and four-key rapid-trigger playground identify the project.

## Choose a component

| Task | Pattern |
| --- | --- |
| Show a keyboard | Use [Keyboard](src/components/Keyboard.svelte) with the page's selection mode and overlay. Use [TravelWaveform](src/components/TravelWaveform.svelte) for live travel, [TravelDiagram](src/components/TravelDiagram.svelte) for dead zones and [SwitchIcon](src/components/SwitchIcon.svelte) for switch housings. |
| Pick a device | [Devices](src/components/DeviceDialog.svelte) separates connected hardware from simulations. [Demo devices](src/components/DemoDevicePicker.svelte) offers grid and list views, layout previews, recent devices, search, sorting and filters. Keep the model name and active state legible in both views. |
| Present settings | Use the [Settings](src/pages/Settings.svelte) pattern of underline tabs and a single column of labelled controls. Use `.settings-list` and `.setting-row` for related preferences. |
| Repeat an action across items | Follow [Profiles](src/pages/Profiles.svelte), [Macros](src/pages/Macros.svelte) and [Advanced keys](src/pages/AdvancedKeys.svelte). Use `.list` and `.list-item` with hairlines inside a single container. |
| Show status | Pair a small semantic dot with text for active states. Reserve tinted badges for states such as Live or Experimental. Keep static metadata and empty states quiet. |

## Use the theme

[app.css](src/app.css) defines the default palette, spacing patterns and component classes. [appearance.ts](src/lib/appearance.ts) maps **Settings → Appearance** to runtime overrides. The default theme follows the system, with a solid Studio Blue accent, the default surface and Crisp corners.

| Purpose | CSS variables |
| --- | --- |
| Canvas, navigation and panels | `--bg`, `--bg-elev`, `--panel`, `--panel-2`, `--line` |
| Text and supporting labels | `--text`, `--muted`, `--faint` |
| Keyboard | `--case`, `--key`, `--key-top`, `--key-text` |
| Selection, accents and text on accents | `--accent`, `--accent-2`, `--accent-soft`, `--accent-ink` |
| Success, warning and error | `--ok`, `--warn`, `--err` |
| Cards, controls, small details, tags and frames | `--radius`, `--radius-s`, `--radius-xs`, `--radius-tag`, `--radius-frame` |

- Keep solid accents flat. Use `--accent-gradient` under `:root[data-gradients="on"]` for selected accent surfaces such as primary actions, toggles and travel indicators. Keep unpressed keycaps, page backgrounds and panels free of decorative gradients, blur and glow.
- Use `--accent-ink` for readable foregrounds. The default comes from CSS. Custom accents and gradient midpoints use [inkFor](src/lib/util.ts). Check both ends of a custom gradient.
- Use radius tokens so Sharp, Crisp and Rounded settings apply throughout. Use `50%` for true circles. Keep colours for device data, switch samples and lighting previews distinct from theme choices.
- Match the default app styling in the [homepage styles](site/style.css), [interactive demo](site/main.js) and [app icon](public/icons/icon.svg). The homepage ships separately from the app.

## Layout and copy

Use a single collapsible sidebar with the device switcher, grouped pages and utility links. The top bar holds the active profile, connection and save status, and undo and redo. Give the main grid flexible tracks with `minmax(0, 1fr)` and `min-width: 0`. Align multi-column cards at the start so each card fits its contents.

Use sentence case, concise action labels and one primary action per section or dialog. Keep repeated buttons secondary. Keep segmented controls together and let full-row choices share the available width on small screens. Avoid decorative accent stripes, nested bordered cards, all-caps labels, wide letter spacing and introductory text that just repeats the controls.

Use `var(--font)` for labels. For changing measurements use `var(--mono)` and `font-variant-numeric: tabular-nums`. Show the unit next to the value, such as **0.15 mm** or **1,000 Hz**.

## Review a UI change

- [ ] Check system, dark and light modes, a custom accent, a gradient and all three corner styles.
- [ ] Check a small keypad and a full keyboard layout. Verify the selected, active and disabled states using text or shape as well as colour.
- [ ] At 980 px and below, check the compact navigation. At 640 px and below, check stacked settings and segmented controls. At 390 px, keep horizontal scrolling inside the relevant control or keyboard area. The keyboard scales down to a 20 px key unit.
- [ ] Navigate by keyboard. Check visible focus, accessible button names, dialog dismissal and empty search results.
- [ ] Check both hardware and demo paths for affected controls. Show only features available on the current driver and platform.
