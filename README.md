# ILovePPT

Convert images, PDFs, and flattened PowerPoint files into editable slides. ILovePPT runs in your browser and creates movable shapes and pictures. You can also recover editable English text.

ILovePPT never uploads your files or saves them to browser storage. It processes them in memory and creates a PowerPoint download on your device.

The interface uses Astryx components with a violet theme. It builds to static files and requires no server for conversion.

## Convert a file

1. Choose up to 30 PNG, JPG, or WebP images, one PDF, or one flattened PPTX. The total selection limit is 50 MB.
2. Turn on **Recover editable English text** to use the bundled offline OCR. It checks the full slide and retries small text regions, including labels inside colored badges.
3. Select **Download PowerPoint**. Conversion starts immediately and downloads the .pptx when it finishes. Use **Cancel** to stop a conversion and keep your selection. Expand **Slide details** for the results of a batch and any skipped images.

A PDF can contain up to 30 pages. The app renders each page with PDF.js and tries to rebuild its graphics. Use the English text option to recover visible words. This workflow recreates the visible pages as slides. Embedded PDF form fields and PDF interactivity are outside the converter’s scope. Password-protected PDFs need to be unlocked before use.

Editable content in a mixed PowerPoint is preserved. The converter rebuilds slides that consist of a single slide-sized picture. When it cannot recover an object from a page, it keeps that page as an image. Complex artwork and some lettering may remain embedded in pictures.

The layered reconstruction detects flat and linear-gradient fills, rounded cards, short strokes, chart fills and tracks, clipped pictures, wordmarks, and aligned table grids. Where the visible edges support it, the converter reconstructs the parts of a shape hidden by an overlap. Clipped emblems can become groups of independently editable native shapes, and photo cutouts can move separately from their reconstructed backing. Recognized table cells can be edited individually. Simple bar charts with clearly recovered labels, values, and scale support PowerPoint’s **Edit Data** command. Other charts can be recovered as editable shapes. Offline OCR checks fragmented measurements, signs, and units against source pixels where possible.

Supported PDF pages recover original vector paths and, when text recovery is enabled, original text. On mixed pages, supported regions can stay native alongside raster patches for effects such as isolated transparency and dashed strokes. Scans and pages requiring a full-page fallback go through image reconstruction. Review dense tables, measurements, and complex overlaps after conversion.

The converter also checks decoded image dimensions to keep browser memory bounded. If a very high-resolution image exceeds that limit, resize it before converting.

## Run locally

Use Node.js 24 or later.

```text
npm ci --ignore-scripts
npm test
npm run build
npm run preview
```

Open http://127.0.0.1:4173/. PDF.js, OpenCV, and OCR assets are loaded on demand and are bundled with the site.

## Publish on GitHub Pages

Extract the **source ZIP** into the root of a local checkout of your GitHub repository. Use Git or GitHub Desktop to commit and push the files to `main`. This keeps the `.github/workflows`, `src`, and `test` folders intact.

In the repository, choose **Settings → Pages → Build and deployment → Source → GitHub Actions**. Then run **Publish ILovePPT** from the Actions tab or push to `main`. The workflow installs pinned dependencies, runs the checks, builds the site, and deploys the static output. [GitHub Pages workflow documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

For a prebuilt deployment, extract the **static site package**. Publish its contents from the root of a Pages branch or from `/docs` with branch-based publishing selected. Keep the folder layout and the `.nojekyll` file. The static site also works from S3 and CloudFront or any HTTPS static host that serves JavaScript modules and WebAssembly.

## Brand and dependencies

The original purple heart SVG is released under [CC0 1.0](LOGO-LICENSE.md). Meta's Astryx components are shipped under the [MIT license](ASTRYX-LICENSE.txt). Third-party licenses and the English model’s provenance are included in the static build.

