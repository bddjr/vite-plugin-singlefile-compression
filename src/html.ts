import { defaultTreeAdapter as tree, html, parse, serialize, type DefaultTreeAdapterTypes as Nodes } from 'parse5'

export type Element = Nodes.Element

export function attr(element: Element, name: string) {
    return element.attrs.find(a => !a.namespace && a.name === name)?.value
}

export function setAttr(element: Element, name: string, value: string) {
    const existing = element.attrs.find(a => !a.namespace && a.name === name)
    if (existing) existing.value = value
    else element.attrs.push({ name, value })
}

export function createElement(tag: string, text?: string) {
    const element = tree.createElement(tag, html.NS.HTML, [])
    if (text) tree.insertText(element, text)
    return element
}

export function parseHTML(source: string) {
    const document = parse(source)
    const root = document.childNodes.find(tree.isElementNode)!
    const head = root.childNodes.find((n): n is Element => tree.isElementNode(n) && n.tagName === 'head')!
    const body = root.childNodes.find((n): n is Element => tree.isElementNode(n) && n.tagName === 'body')
    if (!body) throw new Error('Cannot embed scripts in a frameset document')

    // Collect a snapshot in document order. Template contents are separate, inert fragments.
    const elements: Element[] = []
    const stack = [root]
    while (stack.length) {
        const node = stack.pop()!
        if (node.namespaceURI === html.NS.HTML) elements.push(node)
        for (let i = node.childNodes.length - 1; i >= 0; i--) {
            const child = node.childNodes[i]
            if (tree.isElementNode(child)) stack.push(child)
        }
    }
    return { document, root, head, body, elements }
}

export function serializeHTML(document: Nodes.Document) {
    return serialize(document, serializerOptions)
}

export const serializerOptions = {
    treeAdapter: {
        ...tree,
        getTextNodeContent(node: Nodes.TextNode) {
            const parent = node.parentNode
            // HTML parsing consumes one initial LF in these elements.
            if (node.value.startsWith('\n') && parent && tree.isElementNode(parent)
                && parent.namespaceURI === html.NS.HTML && parent.childNodes[0] === node
                && ['pre', 'textarea', 'listing'].includes(parent.tagName))
                return '\n' + node.value
            return node.value
        },
    },
}
