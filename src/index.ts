import type { UserConfig, PluginOption, ResolvedConfig, ConfigPluginContext, ConfigEnv } from "vite"
import type { OutputBundle, OutputChunk, OutputAsset, PluginContext } from 'rolldown'
import pc from "picocolors"
import { defaultTreeAdapter as tree, serializeOuter } from 'parse5'
import { attr, setAttr, createElement, parseHTML, serializeHTML, type Element } from './html.js'
import { minifyHTML } from './minify-html.js'
import { minifyInlineJS } from './minify-inline-js.js'

import path from 'path'
import fs from 'fs'
import { pathToFileURL } from "url"

import { version as packageVersion, name as packageName } from '../package.json' with { type: "json" }

import type { RollupOptions } from "@bddjr/types-rollupoptions-4.43.0"
import { template } from './getTemplate.js'
import { toDataURL, toDataURL_andGetByteLength } from "./dataurl.js"
import { kB } from "./kB.js"
import { getInnerOptions, type Options, type InnerOptions as InnerOptions } from "./options.js"
import { cutPrefix } from "./cutPrefix.js"
import { type CompressFormat, type CompressFormatAlias, type Compressor } from "./compress.js"
import { sourceToString } from "./source-to-string"

export function singleFileCompression(opt?: Options): PluginOption {
    let conf: ResolvedConfig
    const innerOptions = getInnerOptions(opt)
    return {
        name: packageName,
        enforce: "post",
        config(...args) {
            return setConfig.call(this, innerOptions, ...args)
        },
        configResolved(c) {
            conf = c
        },
        generateBundle: {
            // 修复 #21：等 Vite 替换 __VITE_PRELOAD__ 占位符后再内联 JS，避免动态导入时报 ReferenceError。
            order: "post",
            handler(outputOptions, bundle, isWrite) {
                return generateBundle.call(this, bundle, conf, innerOptions)
            },
        },
    }
}

export default singleFileCompression

export {
    Options,
    CompressFormat,
    CompressFormatAlias,
    Compressor,
}

function setConfig(this: ConfigPluginContext, opt: InnerOptions, config: UserConfig, env: ConfigEnv) {
    config.base ??= './'

    const build = (config.build ??= {})

    build.cssCodeSplit ??= false
    build.assetsInlineLimit ??= () => true
    build.modulePreload ?? build.polyfillModulePreload ?? (build.modulePreload = { polyfill: false })

    if (this?.meta?.rolldownVersion) {
        // Vite 8
        const rolldownOptions = build.rolldownOptions ?? build.rollupOptions ?? (build.rolldownOptions = {})

        for (const output of [rolldownOptions.output ??= {}].flat(1)) {
            output.codeSplitting ?? output.inlineDynamicImports ?? (output.codeSplitting = false)
        }
    } else {
        // Vite oldest
        const rollupOptions = (build.rollupOptions ??= {}) as RollupOptions

        for (const output of [rollupOptions.output ??= {}].flat(1)) {
            output.inlineDynamicImports ??= true
        }
    }
}

async function generateBundle(this: PluginContext, bundle: OutputBundle, config: ResolvedConfig, options: InnerOptions) {
    if (!options.quiet) console.log(
        pc.reset('\n\n') +
        pc.cyan(packageName + ' ' + packageVersion) +
        ' ' +
        (options.enableCompress
            ? pc.green(options.compressFormat + ' ' + (
                options.useBase128
                    ? 'base128-ascii'
                    : 'base64'
            ))
            : pc.red('disable-compress')
        )
    )

    // rename
    if (options.rename
        && options.rename != "index.html"
        && Object.prototype.hasOwnProperty.call(bundle, "index.html")
        && !Object.prototype.hasOwnProperty.call(bundle, options.rename)
    ) {
        bundle[options.rename] = bundle["index.html"]
        bundle[options.rename].fileName = options.rename
        delete bundle["index.html"]
    }

    const distURL = pathToFileURL(config.build.outDir).href + '/'
    /** "assets/" */
    const assetsDir = path.posix.join(config.build.assetsDir, '/')
    /** "./assets/" */
    const assetsDirWithBase = config.base + assetsDir

    const globalDelete = new Set<string>()
    const globalDoNotDelete = new Set<string>()
    const globalRemoveDistFileNames = new Set<string>()
    const globalAssetsDataURLCache = {} as {
        [key: string]: {
            dataURL: string,
            byteLength: number
        }
    }
    const globalPublicFilesCache = {} as {
        [key: string]: {
            buffer: Buffer,
            dataURL: string,
            size: number,
        }
    }

    /** format: ["assets/index-XXXXXXXX.js"] */
    const bundleAssetsNames = [] as string[]
    /** format: ["index.html"] */
    const bundleHTMLNames = [] as string[]

    for (const name in bundle) {
        if (name.startsWith(assetsDir))
            bundleAssetsNames.push(name)
        else if (/\.html$/i.test(name))
            bundleHTMLNames.push(name)
    }

    for (const htmlFileName of bundleHTMLNames) {
        if (!options.quiet) console.log("\n  " + pc.underline(pc.cyan(distURL) + pc.greenBright(bundle[htmlFileName].fileName)))

        // init
        const htmlChunk = bundle[htmlFileName] as OutputAsset
            , oldHTML = sourceToString(htmlChunk.source)
            , page = parseHTML(oldHTML)
            , { elements, head, body } = page
            , thisDel = new Set<string>()
            , newJSCode: string[] = []
            , scriptElement = elements.find(e => e.tagName === 'script'
                && attr(e, 'type')?.toLowerCase() === 'module'
                && attr(e, 'src')?.startsWith(assetsDirWithBase))
            , scriptName = scriptElement ? cutPrefix(attr(scriptElement, 'src')!, config.base) : ''
            , compressHeadElements: Element[] = []

        let oldSize = options.quiet ? NaN : Buffer.byteLength(oldHTML)

        if (scriptElement) tree.detachNode(scriptElement)
        if (options.minifyInlineJS) await minifyInlineJS(elements, htmlFileName)

        // get css tag
        let allCSS = ''
        const linkStylesheet = elements.filter(e => e.tagName === 'link'
            && attr(e, 'rel')?.toLowerCase() === 'stylesheet'
            && attr(e, 'href')?.startsWith(assetsDirWithBase))
        for (const element of linkStylesheet) {
            const name = cutPrefix(attr(element, 'href')!, config.base)
            thisDel.add(name)
            const css = bundle[name] as OutputAsset
            const cssSource = sourceToString(css.source)
            if (cssSource) {
                if (!options.quiet) oldSize += Buffer.byteLength(cssSource)
                // do not delete not inlined asset
                for (const name of bundleAssetsNames) {
                    if (cssSource.includes(name.slice(assetsDir.length)))
                        globalDoNotDelete.add(name)
                }
                // add script for load css
                allCSS += cssSource.replace(/(\s*\/\*([^*]|\*(?!\/))*\*\/)*\s*$/, '')
            }
            // remove tag
            if (options.enableCompress)
                tree.detachNode(element)
        }
        if (allCSS) {
            const e = createElement('style', allCSS)
            if (options.enableCompress) {
                compressHeadElements.push(e)
            } else {
                tree.insertBefore(linkStylesheet[0].parentNode!, e, linkStylesheet[0])
                for (const e of linkStylesheet) {
                    tree.detachNode(e)
                }
            }
        }

        // inline html assets
        const assetsDataURL = {} as { [key: string]: string }
        if (options.tryInlineHtmlAssets) {
            for (const element of elements) {
                const src = attr(element, 'src')
                if (element === scriptElement || !src?.startsWith(assetsDirWithBase)) continue
                const name = cutPrefix(src, assetsDirWithBase)
                if (/\.js$/i.test(name))
                    continue
                if (!options.enableCompress || !Object.prototype.hasOwnProperty.call(assetsDataURL, name)) {
                    const bundleName = assetsDir + name
                    const a = bundle[bundleName] as OutputAsset
                    if (!a)
                        continue
                    thisDel.add(bundleName)
                    let dataURL: string
                    if (Object.prototype.hasOwnProperty.call(globalAssetsDataURLCache, name)) {
                        const cache = globalAssetsDataURLCache[name]
                        if (!options.quiet) oldSize += cache.byteLength
                        dataURL = cache.dataURL
                    } else if (options.quiet) {
                        // quiet
                        dataURL = toDataURL(name, a.source)
                        globalAssetsDataURLCache[name] = {
                            dataURL,
                            byteLength: NaN
                        }
                    } else {
                        // not quiet
                        const result = toDataURL_andGetByteLength(name, a.source)
                        oldSize += result.byteLength
                        dataURL = result.dataURL
                        globalAssetsDataURLCache[name] = result
                    }
                    if (options.enableCompress) {
                        assetsDataURL[name] = dataURL
                    } else {
                        setAttr(element, 'src', dataURL)
                    }
                }
                if (options.enableCompress) {
                    setAttr(element, 'src', `data:${name}`)
                }
            }
        }

        // inline html favicon
        const getPublicIcon = (faviconName: string) => {
            if (Object.prototype.hasOwnProperty.call(globalPublicFilesCache, faviconName)) {
                return globalPublicFilesCache[faviconName]
            }
            // dist/favicon.ico
            let _path = path.join(config.build.outDir, faviconName)
            if (fs.existsSync(_path)) {
                globalRemoveDistFileNames.add(faviconName)
            } else {
                // public/favicon.ico
                _path = path.join(config.publicDir, faviconName)
                if (!fs.existsSync(_path)) return null
            }
            // read
            const b = fs.readFileSync(_path)
            return globalPublicFilesCache[faviconName] = {
                buffer: b,
                dataURL: toDataURL(faviconName, b),
                size: b.length
            }
        }

        const linkFaviconAll = elements.filter(e => e.tagName === 'link'
            && /^(shortcut )?icon$/i.test(attr(e, 'rel') ?? '') && attr(e, 'href'))

        if (linkFaviconAll.length == 0) {
            if (options.tryInlineHtmlPublicIcon) {
                const fileCache = getPublicIcon('favicon.ico')
                if (fileCache) {
                    if (!options.quiet) oldSize += fileCache.size
                    const e = createElement('link')
                    setAttr(e, 'rel', 'icon')
                    setAttr(e, 'href', fileCache.dataURL)
                    if (options.enableCompressInlinedIcon) {
                        compressHeadElements.push(e)
                    } else {
                        tree.appendChild(head, e)
                    }
                }
            }
        } else for (const linkFavicon of linkFaviconAll) {
            let faviconName = attr(linkFavicon, 'href')!
            const faviconIsDataURL = /^data:/i.test(faviconName)
            if (!faviconIsDataURL)
                faviconName = cutPrefix(faviconName, config.base)

            const setFaviconDataURL = (dataURL: string) => {
                setAttr(linkFavicon, 'href', dataURL)
                if (options.enableCompressInlinedIcon) {
                    tree.detachNode(linkFavicon)
                    compressHeadElements.push(linkFavicon)
                }
            }

            if (faviconIsDataURL) {
                if (options.enableCompressInlinedIcon) {
                    tree.detachNode(linkFavicon)
                    compressHeadElements.push(linkFavicon)
                }
            } else if (bundleAssetsNames.includes(faviconName)) {
                const asset = bundle[faviconName] as OutputAsset
                if (asset) {
                    setFaviconDataURL(toDataURL(faviconName, asset.source))
                    thisDel.add(faviconName)
                }
            } else if (options.tryInlineHtmlPublicIcon) {
                const fileCache = getPublicIcon(faviconName)
                if (fileCache) {
                    if (!options.quiet) oldSize += fileCache.size
                    setFaviconDataURL(fileCache.dataURL)
                }
            }
        }

        // compressHeadElements
        if (compressHeadElements.length) {
            const html = compressHeadElements.map(v => serializeOuter(v)).join('')
            newJSCode.push(`document.head.insertAdjacentHTML("beforeend",${JSON.stringify(html)})`)
        }

        // fill script
        function inlineHtmlAssets() {
            if (options.tryInlineHtmlAssets) {
                // add script for load html assets
                const assetsJSON = JSON.stringify(assetsDataURL)
                if (assetsJSON !== '{}')
                    newJSCode.push(template.assets(assetsJSON))
            }
        }
        if (scriptElement) {
            thisDel.add(scriptName)
            let { code } = bundle[scriptName] as OutputChunk
            if (!options.quiet) oldSize += Buffer.byteLength(code)
            code = code.replace(/;?\s*$/, '')
            // do not delete not inlined asset
            for (const name of bundleAssetsNames) {
                const assetName = name.slice(assetsDir.length)
                if (code.includes(assetName)) {
                    globalDoNotDelete.add(name)
                    // delete assetsDataURL[assetName]
                }
            }
            inlineHtmlAssets()

            if (options.useImportMetaPolyfill)
                newJSCode.push(template.importmeta(scriptName))

            newJSCode.push(code)
        } else {
            inlineHtmlAssets()
        }

        let outputScript = newJSCode.join(';').replace(/<\/(script)/gi, '<\\/$1')
        if (options.enableCompress) {
            outputScript = await template.base(outputScript, options.compressFormat, options.useBase128, options.compressor)
        }

        tree.appendChild(body, createElement('script', outputScript))
        const newHTML = options.minifyHTML ? minifyHTML(page, allCSS) : serializeHTML(page.document)
        htmlChunk.source = newHTML

        // log
        if (!options.quiet) console.log("  " + pc.gray(kB(oldSize) + " -> ") + pc.cyanBright(kB(Buffer.byteLength(newHTML))) + '\n')

        // delete assets
        for (const name of thisDel) {
            globalDelete.add(name)
        }
    }

    if (options.removeInlinedAssetFiles) {
        // delete inlined assets
        for (const name of globalDelete) {
            // do not delete not inlined asset
            if (!globalDoNotDelete.has(name))
                delete bundle[name]
        }
    }
    if (options.removeInlinedPublicIconFiles) {
        // delete inlined public files
        const { outDir } = config.build
        const mustStartsWith = path.resolve(outDir) + path.sep
        for (const name of globalRemoveDistFileNames) {
            try {
                const _path = path.resolve(outDir, name)
                if (_path.startsWith(mustStartsWith)) {
                    fs.rmSync(_path, { force: true })
                }
            } catch (e) {
                if (!options.quiet) console.error(e)
            }
        }
    }

    if (!options.quiet) console.log(pc.green('Finish.') + pc.reset('\n'))
}
