# LearnVault brand

The brand is the name **LearnVault** set as text in the display serif (Literata, 600). There is no logo, seal or motto. The design record is [`DESIGN.md`](../../../DESIGN.md).

## Icon

Two letters: a serif capital L and an italic v, with no background, no symbol and no gold.

| File | Use |
| --- | --- |
| `learnvault-icon.svg` | The app icon, and the source of `crates/desktop/icons/icon.png` and `icon.ico` (all sizes). Letters in `#8B7F6C`, a mid warm tone that reads on light and dark surfaces |
| `../../../apps/web-next/public/favicon.svg` | The browser favicon: the same letters, ink `#1C1815` on light tabs and cream `#F5EEE2` on dark tabs (`prefers-color-scheme`) |

All brand assets are vector. `icon.png` and `icon.ico` are the only brand rasters allowed in the repository; render them from the SVG with ImageMagick, never draw them by hand:

```sh
magick -background none -density 1200 docs/design/branding/learnvault-icon.svg -resize 512x512 -depth 8 PNG32:crates/desktop/icons/icon.png
```

The hygiene check refuses raster images in this folder.

## Do not

- Add a tile, colour, shadow or gradient to the letters, or redraw them.
- Show the icon beside the name inside the app: the interface uses the text wordmark alone.
- Suggest endorsement by a school or an accrediting body. LearnVault is a personal study tool.
