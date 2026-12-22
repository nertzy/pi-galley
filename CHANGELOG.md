# Changelog

Notable changes to `pi-galley` are documented here.

## [Unreleased]

## [0.3.0] - 2026-12-27

### Added

- Added flush-right alignment (`/galley right`, `PI_GALLEY_ALIGN=right`) that places the galley against the right edge.
- Added a `widgets` setting (`/galley widgets full|column`, `PI_GALLEY_WIDGETS`) that runs extension widgets above and below the editor full width by default or keeps them in the galley.

### Fixed

- Fixed wide Mermaid breakout in compiled Pi builds without an on-disk `node_modules` tree by measuring diagrams through Pi's Markdown transform pipeline instead of resolving Pi's Mermaid package from disk; diagrams wider than the terminal now stay in the galley.
- Fixed wide Mermaid breakout, full-width tool output, and image-width hints with virtualized transcript containers (such as Pi-Bolt's `TranscriptContainer`), adopting rows lazily on `materialize()` without eagerly materializing deferred history.
- Fixed compatibility with `@earendil-works/pi-tui` 1.6.0 and later, where `Component.render()` returns read-only line arrays.

## [0.2.0] - 2026-11-23

### Added

- Added a global symbol that lets a tool hint how wide its images are drawn: at their natural size, or capped at a number of cells.

## [0.1.1] - 2026-11-11

### Fixed

- Fixed wide Mermaid diagrams staying in the galley, with a warning at session start, on Pi 1.5.1 and later, which renders them with `lovely-mermaid` instead of `grok-mermaid`. Earlier Pi versions keep working.

## [0.1.0] - 2026-10-12

### Added

- Added a measure for Pi's transcript, flush left or centered, with Mermaid diagrams breaking out when wider.
- Added settings that run tool output, the input editor, and the footer full width or in the galley.
- Added global symbols that let other extensions keep a block full width and read the current measure.
