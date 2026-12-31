import { defaultTreeAdapter as tree, html, serializeOuter, type DefaultTreeAdapterTypes as Nodes } from 'parse5'
import { attr, serializerOptions, type Element, type parseHTML } from './html.js'

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '))
const blocks = new Set(('address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure ' +
    'footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre search section summary ul').split(' '))
const verbatim = new Set(['pre', 'listing', 'textarea', 'title', 'template'])
const headTags = new Set(['base', 'link', 'meta', 'title', 'noscript', 'script', 'style', 'template'])
const closesParagraph = new Set(('address article aside blockquote details div dl fieldset figcaption figure ' +
    'footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre search section table ul').split(' '))
const spaces = /[\t\n\f\r ]+/g

function isBlock(node: Nodes.ChildNode | undefined) {
    return node && tree.isElementNode(node) && node.namespaceURI === html.NS.HTML
        && blocks.has(node.tagName) && !attr(node, 'style') && attr(node, 'hidden') == null
}

function compactChildren(parent: Nodes.ParentNode, preserveSpaces: boolean, useBlocks: boolean) {
    const metadata = tree.isElementNode(parent) && (parent.tagName === 'head' || parent.tagName === 'html')
    const children: Nodes.ChildNode[] = []
    for (const node of parent.childNodes) {
        // Keep conditional comments, directives, licenses and hydration markers.
        if (tree.isCommentNode(node) && !/^\s*(?:$|!|\[|\]|#|@|\$|\/\$|\/?ko\b|\?)/i.test(node.data)) continue
        const prev = children[children.length - 1]
        if (prev && tree.isTextNode(prev) && tree.isTextNode(node)) prev.value += node.value
        else children.push(node)
    }
    if (preserveSpaces && !metadata) return children
    // The plugin appends its loader as the last child, after the original body content.
    const end = children.length - (tree.isElementNode(parent) && parent.tagName === 'body' ? 2 : 1)
    const trimEdges = metadata || (tree.isElementNode(parent) &&
        (parent.tagName === 'body' || (useBlocks && isBlock(parent))))
    return children.filter((node, i) => {
        if (!tree.isTextNode(node)) return true
        // CSS Text: keep one segment break rather than forcing a space between CJK characters.
        let value = node.value.replace(spaces, s => s.includes('\n') ? '\n' : ' ')
        if ((i === 0 && trimEdges) || (useBlocks && isBlock(children[i - 1]))) value = value.replace(/^[ \n]/, '')
        if ((i === end && trimEdges) || (useBlocks && isBlock(children[i + 1]))) value = value.replace(/[ \n]$/, '')
        if (metadata && /^[ \n]$/.test(value)) return false
        node.value = value
        return !!value
    })
}

// https://html.spec.whatwg.org/multipage/syntax.html#attributes-2
function attribute(name: string, value: string) {
    if (!value) return ' ' + name
    const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;')
    // A slash, including a trailing slash before ">", belongs to the value.
    // Do not rely on tokenizer error recovery for quotes, backticks or "=".
    if (!/[\t\n\f\r "'`=<>]/.test(value)) return ' ' + name + '=' + escaped
    if (value.includes('"') && !value.includes("'")) return ' ' + name + "='" + escaped + "'"
    return ' ' + name + '="' + escaped.replaceAll('"', '&quot;') + '"'
}

// https://html.spec.whatwg.org/multipage/syntax.html#optional-tags
function omitStart(node: Element, first?: Nodes.ChildNode) {
    if (node.attrs.length) return false
    switch (node.tagName) {
        case 'html': return !first || !tree.isCommentNode(first)
        case 'head': return !first || tree.isElementNode(first)
        case 'body': return !first || (tree.isTextNode(first) && !/^[\t\n\f\r ]/.test(first.value))
            || (tree.isElementNode(first) && !headTags.has(first.tagName))
        default: return false
    }
}

function omitEnd(tag: string, next?: Nodes.ChildNode) {
    const after = next && tree.isElementNode(next) ? next.tagName : ''
    switch (tag) {
        case 'html':
        case 'body': return !next || !tree.isCommentNode(next)
        case 'head': return !next || after === 'body'
        case 'p': return closesParagraph.has(after)
        case 'li': return !next || after === 'li'
        case 'dt': return after === 'dt' || after === 'dd'
        case 'dd': return !next || after === 'dt' || after === 'dd'
        case 'option': return !next || after === 'option' || after === 'optgroup' || after === 'hr'
        case 'optgroup': return !next || after === 'optgroup'
        case 'thead': return after === 'tbody' || after === 'tfoot'
        case 'tbody': return !next || after === 'tbody' || after === 'tfoot'
        case 'tfoot': return !next
        case 'tr': return !next || after === 'tr'
        case 'td':
        case 'th': return !next || after === 'td' || after === 'th'
        default: return false
    }
}

export function minifyHTML({ document, elements }: ReturnType<typeof parseHTML>, css: string) {
    // No layout engine: prefer preserving text when styles can override default rendering.
    let preserveSpaces = /white-space(?:-collapse)?\s*:|@import/i.test(css)
    let useBlocks = !/display\s*:|@import/i.test(css)
    for (const element of elements) {
        if (element.tagName === 'link' && element.parentNode && /\bstylesheet\b/i.test(attr(element, 'rel') ?? '')) {
            preserveSpaces = true
            useBlocks = false
        }
        if (element.tagName !== 'style') continue
        for (const child of element.childNodes) {
            if (!tree.isTextNode(child)) continue
            if (/white-space(?:-collapse)?\s*:|@import/i.test(child.value)) preserveSpaces = true
            if (/display\s*:|@import/i.test(child.value)) useBlocks = false
        }
    }
    // Keep each sibling list local: optional end tags depend on the next
    // emitted sibling, not on the first node following the parent.
    function frame(parent: Nodes.ParentNode, preserve: boolean, end: string) {
        const nodes = compactChildren(parent, preserve, useBlocks)
        parent.childNodes = nodes
        return { nodes, preserve, end, index: 0 }
    }
    const stack = [frame(document, preserveSpaces, '')]
    let output = ''
    while (stack.length) {
        const current = stack[stack.length - 1]
        const node = current.nodes[current.index++]
        if (!node) {
            output += current.end
            stack.pop()
        } else if (!tree.isElementNode(node) || node.namespaceURI !== html.NS.HTML) {
            output += serializeOuter(node, serializerOptions)
        } else {
            const preserve = current.preserve || verbatim.has(node.tagName) || html.hasUnescapedText(node.tagName, true)
                || attr(node, 'contenteditable') != null || /white-space/i.test(attr(node, 'style') ?? '')
            const end = omitEnd(node.tagName, current.nodes[current.index]) ? '' : '</' + node.tagName + '>'
            const container = node.tagName === 'template' ? tree.getTemplateContent(node as Nodes.Template) : node
            const child = frame(container, preserve, end)
            if (!omitStart(node, child.nodes[0])) {
                output += '<' + node.tagName
                for (const { name, value } of node.attrs) output += attribute(name, value)
                output += '>'
            }
            if (!voidTags.has(node.tagName)) stack.push(child)
        }
    }
    return output
}
