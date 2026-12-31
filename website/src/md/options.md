# Options

Example:

```ts
singleFileCompression({
  rename: 'example.html'
}),
```

### rename

Rename index.html

type: `string`

### enableCompress

Enable compress.

default: `true`

type: `boolean`

### useBase128

Use Base128 to encode compressed script.  
If false, use Base64.  
https://www.npmjs.com/package/base128-ascii

This option is only valid when the `enableCompress` option is set to true.

default: `true`

type: `boolean`

### compressFormat

Compress format.

https://developer.mozilla.org/en-US/docs/Web/API/DecompressionStream/DecompressionStream

This option is only valid when the `enableCompress` option is set to true.

default: `"deflate-raw"`

type:
 - `"deflate-raw"`
 - `"deflate"`
 - `"gzip"`
 - `"brotli"`
 - `"zstd"`
 - `"deflateRaw"`
 - `"gz"`
 - `"br"`
 - `"brotliCompress"`
 - `"zstandard"`
 - `"zst"`

### compressor

Custom compressor.

This option is only valid when the `enableCompress` option is set to true.

type: `(script: string) => (Uint8Array | Promise<Uint8Array>)`

### minifyHTML

Default: `true` (boolean)

Minify the head and body. Remove ordinary comments, shorten attributes and omit
optional tags where HTML permits. Keep inline word separators, preformatted text,
and framework markers. JavaScript and CSS are not minified by this option.

The minifier cannot compute the final CSS layout. Set `minifyHTML: false` if
your page relies on exact whitespace or custom comment markers.

Since 2.5.0, `htmlMinifierTerser: false` still disables minification, but custom
Terser options and the old minifier exports are no longer supported.

### minifyInlineJS

Default: `true` (boolean)

Classic inline scripts are minified in place by default. Set `minifyInlineJS: false`
to leave them unchanged. This uses Vite's built-in minifier (Oxc via Rolldown on Vite 8,
esbuild on Vite 3–7). No extra package is needed. Global names and script order
are preserved. Scripts with `src`, modules, import maps and JSON data are skipped.

This option is independent of `minifyHTML` and `enableCompress`. Classic
scripts stay in the HTML so they can run synchronously during parsing.

### tryInlineHtmlAssets

Try inline html used assets, if inlined or not used in JS.

default: `true`

type: `boolean`

### removeInlinedAssetFiles

Remove inlined asset files.

default: `true`

type: `boolean`

### tryInlineHtmlPublicIcon

Try inline html favicon, if icon is in public dir.

default: `true`

type: `boolean`

### removeInlinedPublicIconFiles

Remove inlined html favicon files.

default: `true`

type: `boolean`

### enableCompressInlinedIcon

Enable compress inlined html favicon.

This option is only valid when the `enableCompress` option is set to true.

⚠️ Not works on Safari (See [#20](https://github.com/bddjr/vite-plugin-singlefile-compression/issues/20))

default: `false`

type: `boolean`

### useImportMetaPolyfill

Use import.meta polyfill.

default: `false`

type: `boolean`

### quiet

Do not log.

default: `false`

type: `boolean`
