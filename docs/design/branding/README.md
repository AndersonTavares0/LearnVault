# LearnVault brand

The brand is the name **LearnVault** set as text in the display serif (Literata, 600). There is no logo, seal or motto. The design record is [`DESIGN.md`](../../../DESIGN.md).

## Icon

Two letters, a serif capital L and an upright v, taken from the Literata outlines (weight 600, optical size 14). No symbol and no gold.

| File | Use |
| --- | --- |
| `learnvault-icon.svg` | The app icon: cream `#F5EEE2` letters on a rounded warm-ink `#1C1815` tile. Source of `crates/desktop/icons/icon.png` and `icon.ico`. The tile is needed because app stores and platforms (Apple HIG, PWA) require an opaque icon |
| `../../../apps/web-next/public/favicon.svg` | The browser favicon: the same letters with no tile, ink `#1C1815` on light tabs and cream `#F5EEE2` on dark tabs (`prefers-color-scheme`; Safari ignores it and follows the system theme) |

All brand assets are vector. `icon.png` and `icon.ico` are the only brand rasters allowed in the repository; render them from the SVG with ImageMagick, never draw them by hand:

```sh
magick -background none -density 1200 docs/design/branding/learnvault-icon.svg -resize 512x512 -depth 8 PNG32:crates/desktop/icons/icon.png
magick -background none -density 1200 docs/design/branding/learnvault-icon.svg -define icon:auto-resize=256,128,64,48,32,16 crates/desktop/icons/icon.ico
```

The hygiene check refuses raster images in this folder.

## Do not

- Redraw the letters or add colour, shadows or gradients to them.
- Show the icon beside the name inside the app: the interface uses the text wordmark alone.
- Suggest endorsement by a school or an accrediting body. LearnVault is a personal study tool.
