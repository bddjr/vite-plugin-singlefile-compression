import { defaultTreeAdapter as tree } from 'parse5'
import { attr, type Element } from './html.js'

// HTML classic script types, including legacy JavaScript MIME types.
const javascriptType = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i

function isClassicScript(element: Element) {
    if (element.tagName !== 'script' || attr(element, 'src') != null) return false
    const type = attr(element, 'type')
    if (type == null) {
        const language = attr(element, 'language')
        return !language || javascriptType.test('text/' + language)
    }
    return !type || javascriptType.test(type.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''))
}

export async function minifyInlineJS(elements: Element[], filename: string) {
    const scripts = elements.filter(isClassicScript)
    if (!scripts.length) return
    const vite = await import('vite')
    for (const [index, script] of scripts.entries()) {
        const text = script.childNodes[0]
        if (!text || !tree.isTextNode(text)) continue
        // Each script executes at its original parser position. Later scripts and
        // event handlers can reference global declarations by their original names.
        const id = filename + '.inline-' + (index + 1) + '.js'
        let code: string
        if (typeof vite.minifySync === 'function') {
            // Vite 8 re-exports Rolldown's Oxc minifier.
            const result = vite.minifySync(id, text.value, {
                module: false,
                mangle: { toplevel: false },
                codegen: { removeWhitespace: true, legalComments: 'inline' },
            })
            if (result.errors.length) throw new Error(id + ': ' + result.errors[0].message)
            code = result.code
        } else {
            // Vite 3–7: leave format unset to preserve classic script semantics.
            const result = await vite.transformWithEsbuild(text.value, id, {
                loader: 'js', minify: true, sourcemap: false, legalComments: 'inline',
            })
            code = result.code
        }
        if (Buffer.byteLength(code) < Buffer.byteLength(text.value)
            && !/<\/script[\t\n\f\r />]/i.test(code)) text.value = code
    }
}
