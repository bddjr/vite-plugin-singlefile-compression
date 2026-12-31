import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse, serialize } from 'parse5'
import plugin from '../dist/index.js'

async function render(source, options = {}, assets = {}) {
    const instance = plugin({ quiet: true, enableCompress: false, tryInlineHtmlPublicIcon: false, ...options })
    instance.configResolved({ base: './', build: { assetsDir: 'assets', outDir: 'dist' } })
    const page = { type: 'asset', source }
    const bundle = { 'index.html': page, ...assets }
    await instance.generateBundle.handler({}, bundle, false)
    assert.deepEqual(Object.keys(bundle), ['index.html'])
    return page.source
}

test('preserve body text and spacing after the browser parses the result', async () => {
    const body = [
        '<span>a</span> <span>b</span><span>c</span>',
        '<div style="display:inline">d</div>  <div style="display:inline">e</div>',
        '<div style="white-space:pre-wrap"> 一\n  二\t&nbsp; </div>',
        '<pre>\n\n  pre\n</pre><textarea>\n\n a &amp; b</textarea>',
        '<template><pre>\n\n x </pre><span>a</span> <span>b</span></template>',
        '<svg><text> a  b </text></svg><noscript> a &amp; b </noscript>',
        '<!--[--><b>one</b><!-- --> <i>two</i><!--]-->',
    ].join('\n')
    const page = '<!doctype html><body>' + body
    const output = await render(page)
    const expected = page.replace('d</div>  <div', 'd</div> <div').replace('</div>\n<pre>', '</div><pre>')
    assert.equal(serialize(parse(output)), serialize(parse(expected + '<script></script>')))
})

test('compact head metadata without changing title, raw text or opt-out behavior', async () => {
    const head = '<title> a  b </title>\n <!-- note -->\n <style>p { white-space: pre }</style>'
    const output = await render(head)
    assert.ok(output.includes('<title> a  b </title><style>p { white-space: pre }</style>'))
    for (const options of [{ minifyHTML: false }, { htmlMinifierTerser: false }]) {
        assert.ok((await render(head, options)).includes(head))
    }
})

test('inline bundle resources while leaving inert template and external URLs alone', async () => {
    const output = await render(`
        <link rel="stylesheet" href="./assets/site.css">
        <link rel="icon" href="./assets/logo.png">
        <script type="module" src="./assets/site.js"></script>
        <img src="./assets/logo.png"><img src="https://example.org/logo.png">
        <template><img src="./assets/logo.png"></template>`, {}, {
        'assets/site.css': { type: 'asset', source: 'p{color:red}' },
        'assets/site.js': { type: 'chunk', code: 'console.log(42)' },
        'assets/logo.png': { type: 'asset', source: Uint8Array.of(1, 2, 3) },
    })
    assert.match(output, /<style>p\{color:red\}<\/style>/)
    assert.ok(output.includes('<script>console.log(42)</script>'))
    assert.equal(output.match(/data:image\/png;base64,AQID/g)?.length, 2)
    assert.ok(serialize(parse(output)).includes('<img src="https://example.org/logo.png">'))
    assert.ok(serialize(parse(output)).includes('<template><img src="./assets/logo.png"></template>'))
})

test('remove commented markup, not literal comment syntax in raw or escapable text', async () => {
    const source = `<!-- top --><head><!-- <link href="old"> --></head><body>
        <!-- <img src="old"> --><div>one <!-- note --> two</div>
        <script>const s = "<!-- literal -->"</script>
        <textarea><!-- literal --></textarea><pre><!-- old -->\nline</pre>`
    const output = await render(source, { minifyInlineJS: false })
    assert.doesNotMatch(output, /old|note|top/)
    assert.ok(output.includes('<div>one two</div>'))
    assert.ok(output.includes('const s = "<!-- literal -->"'))
    assert.ok(serialize(parse(output)).includes('<textarea>&lt;!-- literal --&gt;</textarea><pre>\nline</pre>'))
})

test('short attributes must tokenize to the same names and values', async () => {
    const attrs = "id='a' disabled='' data-a='a=b' data-b='a b' data-c='a&amp;b' " +
        "data-d='a&#34;b' data-e='a&#39;b' data-f='a&#96;b' data-g='&lt;&gt;' " +
        "data-h='&#9;' data-i='&amp;copy;' data-j='&quot;&apos;' data-k='x/'"
    const source = '<input ' + attrs + '>'
    const output = await render(source)
    assert.ok(output.includes('<input id=a disabled data-a="a=b"'))
    assert.ok(output.includes('data-k=x/>'))
    assert.equal(serialize(parse(output)), serialize(parse(source + '<script></script>')))
})

test('omit only optional tags and keep body scripts out of the head', async () => {
    const input = '<body><script>let a=1</script><ul><li>a</li><li>b</li></ul>' +
        '<table><tr><td>1</td><td>2</td></tr></table>'
    const output = await render(input)
    assert.ok(output.startsWith('<body><script>'))
    assert.ok(output.includes('<ul><li>a<li>b</ul>'))
    assert.equal(serialize(parse(output)), serialize(parse(input + '<script></script>')))
})

test('default JS minification keeps classic scripts separate and preserves global declarations', async () => {
    const source = `<body><script nonce="abc">
        // first script
        const prefix = 'Hello ';
        function greeting(name) { return prefix + name; }
    </script><div id="middle"></div><script type="text/javascript">
        // second script
        globalThis.result = greeting('world') + ('</scr' + 'ipt>');
    </script>`
    assert.ok((await render(source, { minifyInlineJS: false })).includes('// first script'))
    const output = await render(source)
    assert.doesNotMatch(output, /first script|second script/)
    const body = parse(output).childNodes[0].childNodes[1]
    assert.deepEqual(body.childNodes.map(n => n.tagName), ['script', 'div', 'script', 'script'])
    assert.equal(body.childNodes[0].attrs[0].value, 'abc')
    const context = {}
    for (const i of [0, 2]) runInNewContext(body.childNodes[i].childNodes[0].value, context)
    assert.equal(context.result, 'Hello world</script>')
})

test('minifyInlineJS skips non-classic scripts and works independently of HTML minification', async () => {
    const other = ['type="module"', 'type="importmap"', 'type="application/ld+json"',
        'type="text/template"', 'language="vbscript"', 'src="/vendor.js"']
        .map(attrs => '<script ' + attrs + '>  unchanged  </script>').join('')
    const output = await render(other + '<script>  /* ordinary */  run( 1 ); </script>',
        { minifyHTML: false })
    assert.ok(output.includes(other))
    assert.ok(output.includes('<script>run(1);</script>'))
})
