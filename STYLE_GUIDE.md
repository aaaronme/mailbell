# Mailbell style guide

Mailbell uses translucent chrome over a theme-colored canvas. The inbox stays compact and the reading pane uses a denser surface for long-form text.

## Surfaces

| Class | Use |
| --- | --- |
| `glass-panel` | The sidebar, inbox, and settings sections. |
| `reading-surface` | A denser fill on a `glass-panel` behind message content. |
| `glass-toolbar` | Floating title bars, conversation actions, and the one-time code dock. |
| `menu-surface` | Menus and the keyboard shortcut dialog. |
| `glass-selection` | The active mailbox, conversation, tab, or filter. |
| `bg-glass-control` | Fields and segmented control tracks. |

Glass styles live in `entrypoints/popup/style.css`. They share a fine border, an inset highlight, and a soft shadow. The opaque base fill covers browsers without backdrop filters and reduced-transparency preferences. Put blur on shared surfaces and keep the rows inside them lightweight.

## Color and typography

The user’s theme supplies the canvas, ambient tints, and surface colors through `lib/theme.ts`. Use `foreground` at full strength for primary text, around 75% for secondary labels, and around 60% for metadata. Use `bell` for one-time codes and `destructive` for errors. Email HTML retains its own styling inside the reader’s shadow root.

Use Geist for interface text. Body text is 14px, metadata is 12px, and conversation subjects get more room in the reader. Use `font-medium` for emphasis and `tabular-nums` for timestamps and counts.

## Controls and interaction

- `PageHeader` provides the sticky title and action bar. Use `PageTitle` for the route heading.
- `Button` owns pill shapes and icon hit areas. Keep icon positions stable when optional actions disappear.
- `Input` and `Textarea` use rounded fields with a visible focus border. Menu items highlight inside the menu’s rounded edge.
- Apply `hover:bg-foreground/5` to rows and use `glass-selection` for the active item. Pair the style with the appropriate state attribute such as `aria-current`, `aria-pressed`, or `aria-selected`.
- The global focus outline lives in `style.css`. Use `focus-row` and `focus-row-target` when a nested control should outline the whole row.
- Use `glass-interactive` for hover and press feedback, with `glass-row` for wider targets. The reflection moves inside its own layer so pointer targets keep their positions. Reduced-motion settings keep the highlight and skip the lift and menu animations.

## Verification

Check light and dark themes, the toolbar viewport, and the mail tab at its narrow and wide layouts. Run `pnpm test`. `lib/design/rules.ts` enforces shared tokens, theme-relative colors, and centralized shadows across the React UI.
