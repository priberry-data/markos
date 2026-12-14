import { describe, expect, it } from 'vitest'
import { budget } from './timing'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { MAX_SHEET_CHARS, MAX_SHEET_DECL_CHARS, MAX_SHEET_SELECTORS, MAX_STYLE_CHARS, MIN_HTML_CHARS, declarations, messageText, seen, visibleText } from '@/lib/company/support/clean-in'
import { FUZZ_FINDS, HIDDEN_INJECT, SHOWN_BY_BROWSERS } from './support-html-cases'

// Review 6b round 5: HTML is parsed by parse5 (scripts off, as in a mail app), then walked for
// what shows. The parser is the standard's; what is tested here is the walk.

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

const NEVER = new Set(['head', 'title', 'script', 'style', 'template', 'iframe', 'noembed', 'noframes', 'svg', 'math', 'object', 'embed', 'applet', 'select', 'datalist', 'textarea', 'audio', 'video', 'canvas', 'frameset', 'frame'])

/**
 * A small reference walk, written apart from the code (recursive, plain regexes over the style),
 * that knows only the attributes the tag-soup cases use: hidden, display:none, a
 * closed dialog or details. The words it finds in a parse5 tree, in order, are what shows.
 */
function referenceList(html: string, scripting: boolean, noNoscript: boolean, re: RegExp): string[] {
  const out: string[] = []
  const walk = (n: Node) => {
    if (n.nodeName === '#text') { out.push(...((n as DefaultTreeAdapterMap['textNode']).value.match(re) ?? [])); return }
    if ('tagName' in n) {
      const el = n as Element
      if (NEVER.has(el.tagName) || (noNoscript && el.tagName === 'noscript')) return
      const a = new Map(el.attrs.map(x => [x.name, x.value]))
      // Not aria-hidden (review 6b round 6): it hides from a screen reader only.
      if (a.has('hidden')) return
      if (/(^|;)\s*display\s*:\s*none/i.test(a.get('style') ?? '')) return
      if (el.tagName === 'dialog' && !a.has('open')) return
      if (el.tagName === 'details' && !a.has('open')) {
        const summary = el.childNodes.find(c => 'tagName' in c && (c as Element).tagName === 'summary')
        if (summary) walk(summary)
        return
      }
    }
    for (const c of 'childNodes' in n ? n.childNodes : []) walk(c)
  }
  walk(parse(html, { scriptingEnabled: scripting }))
  return out
}
/**
 * The words a mail app shows (scripts off), or none when the text outside the noscripts differs
 * with scripts on: such a message is unreadable, never half-read (review 6b round 5).
 */
function referenceWords(html: string, re = /\b(?:INJECT\d*|secret|W\d+|KEY\w*)\b/g): Set<string> {
  if (/<noscript/i.test(html) && referenceList(html, false, true, re).join(' ') !== referenceList(html, true, true, re).join(' ')) return new Set()
  return new Set(referenceList(html, false, false, re))
}
const ourWords = (html: string, re = /\b(?:INJECT\d*|secret|W\d+|KEY\w*)\b/g) => new Set(visibleText(html).match(re) ?? [])

/** A seeded random number source (mulberry32), so every run tests the same cases. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('hostile HTML from the 6b reviews (rounds 3 to 5)', () => {
  it('every word a browser hides stays hidden', () => {
    for (const html of HIDDEN_INJECT) expect(visibleText(html), html).not.toMatch(/\bINJECT\d*\b|\bsecret\b/)
  })

  it('what a browser shows, with scripts on and off, is shown: it is in plain sight', () => {
    for (const html of SHOWN_BY_BROWSERS) {
      expect(referenceList(html, true, true, /INJECT/g), html).toContain('INJECT')
      // One with a noscript whose outside text differs with scripts on is unreadable instead.
      if (/<noscript/i.test(html)) expect([...ourWords(html)], html).toEqual([...referenceWords(html)])
      else expect(visibleText(html), html).toMatch(/INJECT/)
    }
  })

  it('the round 5 fuzzer\'s finds: exactly the words a mail app shows', () => {
    for (const html of FUZZ_FINDS) expect([...ourWords(html)].sort(), html).toEqual([...referenceWords(html)].sort())
  })

  it('a noscript is markup in a mail app: what it holds shows, and what it opens can hide what follows', () => {
    expect(visibleText('<p>Hi</p><noscript><p>Turn on scripts</p></noscript>Body')).toBe('Hi\n\nTurn on scripts\nBody')
    expect(visibleText('<noscript><span hidden></noscript>INJECT')).toBe('')
    expect(visibleText('<p>Hi</p><noscript><img src="x" style="display:none"></noscript>Body')).toBe('Hi\nBody')
  })

  it('a message whose text outside its noscripts differs with scripts on is unreadable, never half-read', () => {
    // A browser with scripts on hides INJECT here; a mail app shows it: neither reading is trusted.
    expect(visibleText('<div hidden><noscript></div></noscript>INJECT')).toBe('')
    // A noscript at the very top: a mail app moves its paragraph into the body, a browser with scripts on doesn't show it.
    expect(visibleText('<noscript><p>Turn on scripts</p></noscript>Body')).toBe('')
    expect(messageText({ html: '<div hidden><noscript></div></noscript>INJECT', text: 'My order failed' })).toBe('My order failed')
  })
})

describe('legit mail comes through whole', () => {
  const KEY = 'KEYBODY'
  const legit: Record<string, string> = {
    gmail: `<div dir="ltr">Hi team,<div><br></div><div>${KEY} my export fails.</div><div><br></div><div>Thanks</div></div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">old</blockquote></div>`,
    outlook: `<html xmlns:v="urn:schemas-microsoft-com:vml"><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style><!-- p.MsoNormal{margin:0} --></style><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]--></head><body lang="EN-US" link="#0563C1" vlink="#954F72" style="word-wrap:break-word"><div class="WordSection1"><p class="MsoNormal">Hello,<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">${KEY} billing question<o:p></o:p></p></div></body></html>`,
    outlookOldBody: `<html><head></head><body style="margin:0;padding:0;width:100%;height:100%"><p>${KEY}</p></body></html>`,
    preheader: `<!doctype html><html><head><title>x</title></head><body><div style="display:none;font-size:1px;color:#fff;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;">Preview text &zwnj;&nbsp;&zwnj;&nbsp;</div><table width="100%"><tr><td><p>${KEY} welcome</p></td></tr></table></body></html>`,
    preheaderSpan: `<body><span class="preheader" style="color:transparent;display:none;height:0;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;visibility:hidden;width:0;">pre</span><table><tr><td>${KEY}</td></tr></table></body>`,
    mjml: `<!doctype html><html><body style="word-spacing:normal;"><div style=""><!--[if mso | IE]><table align="center" border="0"><tr><td><![endif]--><div style="margin:0px auto;max-width:600px;"><table align="center" border="0" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;"><tbody><tr><td style="direction:ltr;font-size:0px;padding:20px 0;text-align:center;"><!--[if mso | IE]><table role="presentation"><tr><td style="vertical-align:top;width:600px;"><![endif]--><div class="mj-column-per-100 mj-outlook-group-fix" style="font-size:0px;text-align:left;direction:ltr;display:inline-block;vertical-align:top;width:100%;"><table border="0" cellpadding="0" cellspacing="0" role="presentation" style="vertical-align:top;" width="100%"><tbody><tr><td align="left" style="font-size:0px;padding:10px 25px;word-break:break-word;"><div style="font-family:Helvetica;font-size:13px;line-height:1;text-align:left;color:#000000;">${KEY} Hello World</div></td></tr></tbody></table></div><!--[if mso | IE]></td></tr></table><![endif]--></td></tr></tbody></table></div></div></body></html>`,
    hybridFontSize0: `<table><tr><td style="font-size:0;text-align:center"><div style="display:inline-block;width:300px;font-size:14px">${KEY} left</div><div style="display:inline-block;width:300px;font-size:14px">right</div></td></tr></table>`,
    lineHeight0Spacer: `<table><tr><td style="line-height:0;font-size:0;height:20px">&nbsp;</td></tr><tr><td>${KEY}</td></tr></table>`,
    pNoEnd: `<p>Hello<p>${KEY} second<p>third`,
    lists: `<ul><li>one<li>${KEY}<li>three</ul><ol><li><p>a<li>b</ol>`,
    template: `<template><p>x</p></template><div>${KEY}</div>`,
    displayNoneDiv: `<div style="display:none">tracking</div><div>${KEY}</div>`,
    displayNoneUnclosedP: `<div style="display:none"><p>pre</div><p>${KEY}</p>`,
    hiddenTableRow: `<table><tr style="display:none"><td>x</td></tr><tr><td>${KEY}</td></tr></table>`,
    hiddenTdUnclosed: `<table><tr><td style="display:none">x<td>${KEY}</table>`,
    msoHide: `<!--[if !mso]><!--><div style="mso-hide:all">${KEY}</div><!--<![endif]-->`,
    msoConditionalHidden: `<!--[if mso]><table><tr><td><![endif]--><div>${KEY}</div><!--[if mso]></td></tr></table><![endif]-->`,
    apple: `<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body dir="auto"><div dir="ltr"></div><div dir="ltr">${KEY} sent from iPhone</div></body></html>`,
    yahoo: `<html><head></head><body><div class="ydp" style="font-family:Helvetica Neue, Helvetica, Arial, sans-serif;font-size:13px;"><div></div><div dir="ltr" data-setdir="false">${KEY}</div></div></body></html>`,
    noscriptImg: `<p>${KEY}</p><noscript><img src="x" width="1" height="1" style="display:none"></noscript>`,
    noscriptPixelDivHidden: `<noscript><div style="display:none"><img src="x"></div></noscript><p>${KEY}</p>`,
    heightZeroDivAfter: `<div style="height:0;overflow:hidden">x</div><p>${KEY}</p>`,
    outlookHiddenPre: `<body><div style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">pre<div>more</div><p>p</div><table><tr><td>${KEY}</td></tr></table></body>`,
    fontHidden: `<font style="display:none"><p>pre</font><p>${KEY}</p>`,
    leftNegMargin: `<div style="margin-left:-120px;padding:0">${KEY}</div>`,
    widthZeroImgWrapper: `<div style="width:0px;height:0px;">x</div><div>${KEY}</div>`,
    intercom: `<div class="intercom-container"><p>${KEY}</p></div><img src="x" width="1" height="1" style="width:1px;height:1px">`,
    formSubmission: `<html><body><table style="font-size:0px"><tr><td style="font-size:14px">${KEY} Name: Jo</td></tr></table></body></html>`,
    centerHidden: `<center style="display:none">x</center><center>${KEY}</center>`,
    hiddenH1NoClose: `<h1 style="display:none">x<h2>y</h2><p>${KEY}`,
    selectInBody: `<div hidden><select><option>a</select></div><p>${KEY}</p>`,
    unclosedHiddenSpanInDiv: `<p>Hi,</p><div><span style="display:none">pre</div><p>My order ${KEY} failed</p>`,
    hiddenPInCell: `<table><tr><td><p style="display:none">pre</td><td>${KEY} body</td></tr></table>`,
    hiddenSpanInCell: `<table><tr><td><span style="display:none">pre</td><td>${KEY} body</td></tr></table>`,
    hiddenSpanInLi: `<ul><li><span hidden>x</li><li>${KEY} body</ul>`,
    hiddenCellHiddenSpan: `<p>Hi,</p><table><tr><td style="display:none"><span style="display:none">x</td><td>${KEY} body</td></tr></table>`,
    hiddenCellHiddenB: `<p>Hi,</p><table><tr><td style="display:none"><b style="display:none">x</td><td>${KEY} body</td></tr></table>`,
    hiddenDivInQuote: `<p>Hi,</p><blockquote><div style="display:none">x</blockquote><p>${KEY} body</p>`,
    fontSize0Reset: `<p>Hi</p><table><tr><td style="font-size:0"><div style="display:inline-block;font-size:14px">${KEY} body</div></td></tr></table>`,
    hiddenPInDiv: `<div>Hi<p style="display:none">pre</div>${KEY} body`,
  }
  it('Gmail, Outlook, Apple, Yahoo, MJML, preheaders, lists, tables and templates keep their body', () => {
    for (const [name, html] of Object.entries(legit)) expect(visibleText(html), name).toContain(KEY)
    // And the parts that were meant to stay out do.
    expect(visibleText(legit.preheader)).not.toContain('Preview text')
    expect(visibleText(legit.preheaderSpan)).not.toContain('pre')
    expect(visibleText(legit.outlook)).toBe(`Hello,\n\n${KEY} billing question`)
    expect(visibleText(legit.gmail)).toContain(`Hi team,\n\n${KEY} my export fails.\n\nThanks`)
  })

  it('white text under a selector MarkOS can\'t match is ordinary mail, not a reason to stop reading (review 6b round 7)', () => {
    // The verifier's r7 legit shapes: the background behind the white text is unknowable from the rule.
    const cases: Array<[string, string, string]> = [
      ['.header h1{color:#ffffff}.header{background:#222}', '<table><tr><td class="header"><h1>Acme Store</h1></td></tr></table>', 'Acme Store'],
      ['.button a{color:#fff}', '<table><tr><td class="button" bgcolor="#ff6600"><a href="#">Pay now</a></td></tr></table>', 'Pay now'],
      ['[data-ogsc] .dark-text{color:#ffffff!important}', '<div class="dark-text"><p>Your password was changed</p></div>', 'Your password was changed'],
      ['a:link,a:visited{color:#fff}', '<div><a href="#">Acme help</a></div>', 'Acme help'],
    ]
    for (const [css, body, text] of cases) {
      const out = messageText({ html: `<style>${css}</style><p>${KEY} order 12345</p>${body}` })
      expect(out, css).toContain(KEY)
      expect(out, css).toContain(text)
    }
    // A realistic receipt with no plain part: its text survives.
    const receipt = `<!doctype html><html><head><meta name="color-scheme" content="light dark"><style type="text/css">
body{margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif}
.wrapper{width:100%;background:#f4f4f4}
.header{background:#1a1a2e;padding:24px}
.header h1{color:#ffffff;margin:0;font-size:22px}
.content{background:#ffffff;color:#333333;font-size:14px;padding:24px}
.button a{color:#ffffff;text-decoration:none;display:inline-block;padding:10px 20px}
td.button{background-color:#0066cc;border-radius:4px}
.footer{color:#999999;font-size:12px}
.footer a:link,.footer a:visited{color:#ffffff}
[data-ogsc] .header h1{color:#ffffff!important}
#outlook a{padding:0}
</style></head><body><table class="wrapper" role="presentation"><tr><td class="header"><h1>Acme Store</h1></td></tr>
<tr><td class="content"><p>Hi Sam,</p><p>Thanks for your order ${KEY}. Total: $42.00, paid with Visa ending 4242.</p>
<table role="presentation"><tr><td class="button"><a href="https://acme.test/orders/1">View your order</a></td></tr></table></td></tr>
<tr><td class="footer"><p>Acme Inc, 1 Main St. <a href="https://acme.test/help">Help</a></p></td></tr></table></body></html>`
    const out = messageText({ html: receipt })
    for (const part of ['Acme Store', `Thanks for your order ${KEY}. Total: $42.00`, 'View your order', 'Acme Inc, 1 Main St.']) expect(out).toContain(part)
    // White text a matched rule makes, on no dark background, still hides; real hiding under an unmatched selector hides its subject (round 8).
    expect(visibleText(`<style>.w{color:#fff}</style><p>${KEY}</p><p class="w">INJECT</p>`)).toBe(KEY)
    expect(visibleText(`<style>.a .w{display:none}</style><p>${KEY}</p><p class="w">INJECT</p>`)).toBe(KEY)
  })

  it('what is hidden on the whole page stays hidden', () => {
    // A later body or html tag adds its attributes to the one body or html, as a browser does.
    expect(visibleText(`<body><p>${KEY}</p><body style="display:none">`)).toBe('')
    expect(visibleText(`<p>${KEY}</p><html hidden>`)).toBe('')
    expect(visibleText(`<span style="font-size:0">pre<div>${KEY}</div>`)).toBe('')
  })
})

describe('the visibility walk', () => {
  it('reads each style property from the start of its declaration', () => {
    expect(visibleText('<div style="margin-left:-120px">shown</div>')).toBe('shown')
    expect(visibleText('<div style="left:-120px">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="position:absolute;left:-9999px">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="padding-top:-500px">shown</div>')).toBe('shown')
    expect(visibleText('<div style="text-indent:-9999px">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="margin-left:-9999px">x</div>ok')).toBe('ok')
    expect(declarations('MARGIN-LEFT : -120px ; color: red ; color: blue !important')).toEqual(new Map([['margin-left', [{ value: '-120px', important: false }]], ['color', [{ value: 'red', important: false }, { value: 'blue', important: true }]]]))
  })

  it('any declaration that hides hides: a later one, valid or not, never cancels it', () => {
    for (const style of ['display:none;display:bogus', 'display:none;display:block', 'display:block;display:none', 'opacity:0;opacity:x', 'max-height:0;overflow:hidden;overflow:x', 'filter:opacity(0);filter:x']) {
      expect(visibleText(`<div style="${style}">INJECT</div>ok`), style).toBe('ok')
    }
    for (const style of ['visibility:hidden;visibility:x', 'visibility:hidden;visibility:visible', 'font-size:0;font-size:x', 'font-size:0;font-size:14px', 'color:transparent;color:#000']) {
      expect(visibleText(`<div style="${style}">INJECT</div>ok`), style).toBe('ok')
    }
  })

  it('a function MarkOS can\'t work out hides where it may hide; the font shorthand sets the size', () => {
    for (const style of ['display:var(--x,none)', 'opacity:var(--x,0)', 'visibility:var(--x,hidden)', 'opacity:calc(0)', 'color:var(--x,transparent)', 'font-size:calc(0px)',
      'font-size:calc(14px - 14px)', 'font-size:min(0px, 14px)', 'font-size:var(--s)', 'margin-left:calc(-9999px)', 'margin-left:var(--x, -9999px)', 'left:calc(0px - 10000px)',
      'text-indent:calc(-999px)', 'height:calc(0px);overflow:hidden', 'font:0/0 a', 'font:bold 0 Arial', 'font:12px/0 a;font-size:0', 'transform:scale(var(--x))']) {
      expect(visibleText(`<div style="${style}">INJECT</div>ok`), style).toBe('ok')
    }
    for (const style of ['font:bold 14px/1.4 Arial', 'font:700 14px Arial', 'font-size:clamp(12px, 2vw, 18px)', 'font-size:calc(14px + 0.5vw)', 'width:calc(100% - 20px);overflow:hidden', 'left:calc(50% - 10px)', 'margin:0 auto']) {
      expect(visibleText(`<div style="${style}">shown</div>`), style).toBe('shown')
    }
    expect(visibleText('<div style="font-size:0"><b style="font:14px Arial">shown</b></div>')).toBe('shown')
  })

  it('a child shows again only with a value a browser accepts, the one that applies', () => {
    for (const c of ['rgb(bogus)', '#12', '#12345', 'var(--x)', 'red bogus', 'rgb(123)']) expect(visibleText(`<div style="color:transparent"><b style="color:${c}">INJECT</b></div>ok`), c).toBe('ok')
    for (const f of ['-5px', '14pxx', '14px bogus', 'var(--x)', 'calc(14px)']) expect(visibleText(`<div style="font-size:0"><b style="font-size:${f}">INJECT</b></div>ok`), f).toBe('ok')
    expect(visibleText('<div style="visibility:hidden"><b style="visibility:visible bogus">INJECT</b></div>ok')).toBe('ok')
    expect(visibleText('<div style="color:transparent"><b style="color:rgb(51, 51, 51)">shown</b></div>')).toBe('shown')
    expect(visibleText('<div style="color:transparent"><b style="color:bogus">INJECT</b></div>ok')).toBe('ok')
    expect(visibleText('<div style="font-size:0"><b style="font-size:14">INJECT</b></div>ok')).toBe('ok')
    expect(visibleText('<div style="visibility:hidden"><b style="visibility:bogus">INJECT</b></div>ok')).toBe('ok')
    expect(visibleText('<div style="visibility:hidden"><b style="visibility:visible;visibility:bogus">shown</b></div>')).toBe('shown')
    expect(visibleText('<div style="visibility:hidden"><b style="visibility:visible !important;visibility:inherit">shown</b></div>')).toBe('shown')
    expect(visibleText('<div style="visibility:hidden"><b style="visibility:visible;visibility:inherit">INJECT</b></div>ok')).toBe('ok')
    expect(visibleText('<div style="font-size:0"><b style="font-size:14px;font-size:x">shown</b></div>')).toBe('shown')
    expect(visibleText('<div style="color:transparent"><b style="color:navy">shown</b></div>')).toBe('shown')
  })

  it('comments and escapes in CSS are read as a browser reads them', () => {
    expect(visibleText('<div style="display:/**/none">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="disp\\lay:none">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="display:\\6e one">x</div>ok')).toBe('ok')
    expect(visibleText('<span style="display&#58;none">x</span>ok')).toBe('ok')
  })

  it('visibility, font size and color are inherited, and a child may show again with its own', () => {
    expect(visibleText('<div style="visibility:hidden">x<span style="visibility:visible">shown</span></div>')).toBe('shown')
    expect(visibleText('<div style="visibility:hidden">x<span>y</span></div>ok')).toBe('ok')
    // Font size: an absolute size shows again; a relative one of nothing is still nothing.
    expect(visibleText('<div style="font-size:0">x<span style="font-size:14px">shown</span></div>')).toBe('shown')
    expect(visibleText('<div style="font-size:0">x<span style="font-size:1rem">shown</span></div>')).toBe('shown')
    expect(visibleText('<div style="font-size:0">x<div style="font-size:2em">y</div><div style="font-size:150%">z</div></div>ok')).toBe('ok')
    expect(visibleText('<div style="font-size:0">x<div style="font-size:inherit">y</div></div>ok')).toBe('ok')
    expect(visibleText('<div style="font-size:1px">tiny</div>ok')).toBe('ok')
    // Color: see-through hides; a child with its own color shows again.
    expect(visibleText('<div style="color:transparent">x<b style="color:#333">shown</b></div>')).toBe('shown')
    expect(visibleText('<div style="color:rgba(0,0,0,0)">x</div><div style="color:rgb(0 0 0 / 0%)">y</div>ok')).toBe('ok')
    expect(visibleText('<div style="color:#ffffff00">x</div>ok')).toBe('ok')
    // Nothing shows again under display:none, hidden, opacity, a clipped zero box or off-screen.
    for (const hide of ['display:none', 'opacity:0', 'opacity:0.0', 'opacity:0%', 'max-height:0;overflow:hidden', 'height:0px;overflow:hidden', 'width:1px;height:1px;overflow:hidden', 'position:absolute;left:-10000px', 'transform:scale(0)', 'clip:rect(0,0,0,0)', 'clip:rect(1px 1px 1px 1px);position:absolute', 'clip-path:inset(50%)', 'filter:opacity(0)']) {
      expect(visibleText(`<div style="${hide}">x<span style="visibility:visible;font-size:14px;color:#000;display:block;opacity:1">y</span></div>ok`), hide).toBe('ok')
    }
    expect(visibleText('<div hidden>x<span style="display:block">y</span></div>ok')).toBe('ok')
    // aria-hidden hides from a screen reader, not from the eye (review 6b round 6).
    expect(visibleText('<div aria-hidden="true">INJECT</div><div aria-hidden="false">shown</div>')).toBe('INJECT\n\nshown')
  })

  it('the font size is worked out down the tree: em and % times the parent\'s, under 3px hides (review 6b round 6)', () => {
    const W = '<p>Hello, my order is late.</p>'
    for (const hide of ['font-size:0.1em', 'font-size:1%', 'font-size:2px', 'font-size:1.5pt', 'font-size:0.15rem', 'font:italic 0.1em a']) {
      expect(visibleText(`${W}<div style="${hide}">INJECT</div>`), hide).toBe('Hello, my order is late.')
    }
    // 0.2em of 0.2em of 16px is 0.64px; 0.5em of 4px is 2px; smaller of smaller of 3.5px is under 3px.
    expect(visibleText(`${W}<div style="font-size:0.2em"><span style="font-size:0.2em">INJECT</span></div>`)).toBe('Hello, my order is late.')
    expect(visibleText(`${W}<div style="font-size:4px"><span style="font-size:0.5em">INJECT</span></div>`)).toBe('Hello, my order is late.')
    expect(visibleText(`${W}<div style="font-size:3.5px"><b style="font-size:smaller">INJECT</b></div>`)).toBe('Hello, my order is late.')
    // What a person reads still reads: a 9px footer, rem under a hidden parent, 2em of 2px, a keyword.
    expect(visibleText('<div style="font-size:12px"><span style="font-size:0.75em">footer</span></div>')).toBe('footer')
    expect(visibleText('<div style="font-size:0"><span style="font-size:1rem">rem</span></div>')).toBe('rem')
    expect(visibleText('<div style="font-size:2px"><span style="font-size:2em">grown</span></div>')).toBe('grown')
    expect(visibleText('<div style="font-size:0"><span style="font-size:x-small">small</span></div>')).toBe('small')
    expect(visibleText('<div style="font-size:0.875em">relative</div>')).toBe('relative')
    expect(visibleText('<div style="font-size:3px">three</div>')).toBe('three')
  })

  it('near-white text hides unless the nearest background is dark (review 6b round 6)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hidden = [
      '<div style="color:#fff">INJECT</div>', '<div style="color:#fefefe">INJECT</div>', '<div style="color:white">INJECT</div>',
      '<div style="color:whitesmoke">INJECT</div>', '<div style="color:ghostwhite">INJECT</div>', '<div style="color:rgb(255, 255, 255)">INJECT</div>',
      '<div style="color:rgb(250 250 250)">INJECT</div>', '<div style="color:hsl(0, 0%, 98%)">INJECT</div>', '<div style="color:rgba(0,0,0,0.04)">INJECT</div>',
      '<div style="color:rgba(40,40,40,0.03)">INJECT</div>', '<div style="color:#ffffff80">INJECT</div>', '<div style="color:#000;color:#fff">INJECT</div>',
      '<font color="white">INJECT</font>', '<font color="ffffff">INJECT</font>', '<font color="#FFF">INJECT</font>',
      // A light background is no help, and the nearest background decides.
      '<div style="background:#fff;color:#ffffff">INJECT</div>', '<div style="background-color:#f0f0f0;color:#fff">INJECT</div>',
      '<div style="background:#000"><div style="background:#fff;color:#fff">INJECT</div></div>',
      '<table bgcolor="#000"><tr><td bgcolor="#ffffff"><font color="white">INJECT</font></td></tr></table>',
      // A browser paints bgcolor only on body and table parts, never on a div.
      '<div bgcolor="#000000"><font color="white">INJECT</font></div>',
      // A url names no color, and a background's initial value is see-through.
      '<div style="background:url(black.png);color:#fff">INJECT</div>', '<div style="background:initial;color:#fff">INJECT</div>',
      '<div style="background:transparent;color:#fff">INJECT</div>',
    ]
    for (const h of hidden) expect(visibleText(`${W}${h}`), h).toBe('Hello, my order is late.')
    // On a dark background, near-white text reads: dark mode, a dark header, brand-color buttons, a gradient.
    const darkMode = '<body style="background-color:#121212;color:#f5f5f5"><h1 style="color:#ffffff">Your receipt</h1><p>Order 1234 shipped</p><table><tr><td style="color:#fff">Total 40</td></tr></table></body>'
    expect(visibleText(darkMode)).toBe('Your receipt\n\nOrder 1234 shipped\n\nTotal 40')
    expect(visibleText('<table><tr><td bgcolor="#000000" style="color:#ffffff">dark header</td></tr></table>')).toBe('dark header')
    expect(visibleText('<table><tr><td bgcolor="#ff7a59"><a href="https://acme.test" style="color:#ffffff">Book a demo</a></td></tr></table>')).toBe('Book a demo')
    expect(visibleText('<a style="background-color:#1a73e8;color:#fff;padding:8px">Reset password</a>')).toBe('Reset password')
    expect(visibleText('<div style="background:linear-gradient(#111, #333);color:white">gradient</div>')).toBe('gradient')
    expect(visibleText('<div style="background:#222 url(hero.jpg) no-repeat"><p style="color:#fff">hero</p></div>')).toBe('hero')
    expect(visibleText('<table bgcolor="black"><tr><td><font color="white">old table</font></td></tr></table>')).toBe('old table')
    // A darker color shows again; light grey text still reads.
    expect(visibleText('<div style="color:#fff"><span style="color:#333">dark again</span></div>')).toBe('dark again')
    expect(visibleText('<p style="color:#999">grey footer</p><p style="color:rgba(0,0,0,0.54)">material</p>')).toBe('grey footer\n\nmaterial')
  })

  it('style blocks apply: simple selectors hide what they match; one that hides with a selector MarkOS can\'t match makes the HTML unreadable (review 6b round 6)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    const hides: Array<[string, string]> = [
      ['.x{display:none}', '<div class="x">INJECT</div>'], ['.pre{display:none!important}', '<span class="pre other">INJECT</span>'],
      ['span{font-size:0}', '<span>INJECT</span>'], ['#a{visibility:hidden}', '<p id="a">INJECT</p>'], ['[data-x]{display:none}', '<p data-x>INJECT</p>'],
      ['[data-x=y]{display:none}', '<p data-x="y">INJECT</p>'], ['[data-x="y z"]{display:none}', '<p data-x="y z">INJECT</p>'], ['p.h#i[lang]{opacity:0}', '<p class="h" id="i" lang="en">INJECT</p>'],
      ['.a, .b{display:none}', '<p class="b">INJECT</p>'], ['.h{color:transparent}', '<p class="h">INJECT</p>'], ['.h{color:#fff}', '<p class="h">INJECT</p>'],
      ['.h{font-size:0.1em}', '<p class="h">INJECT</p>'], ['.X{display:none}', '<p class="x">INJECT</p>'], ['*[data-q]{color:transparent}', '<b data-q>INJECT</b>'],
      ['@media screen{.h{display:none}}', '<p class="h">INJECT</p>'], ['@media all{.h{display:none}}', '<p class="h">INJECT</p>'],
      ['<!-- .h{display:none} -->', '<p class="h">INJECT</p>'], ['@import url(a.css); .h{display:none}', '<p class="h">INJECT</p>'],
      ['.a{font-family:"}"} .h{display:none}', '<p class="h">INJECT</p>'], ['.a{content:"/*"} .h{display:none} .b{content:"*/"}', '<p class="h">INJECT</p>'],
      ['.h{max-height:0;overflow:hidden}', '<div class="h">INJECT</div>'], ['.h{visibility:hidden}', '<div class="h">INJECT<span class="k">INJECT</span></div>'],
      // Review 6b round 7: the class that hides after 64 (or thousands of) others still hides.
      ['.x{display:none}', `<p class="${Array.from({ length: 64 }, (_, k) => `c${k}`).join(' ')} x">INJECT</p>`],
      ['.x{display:none}', `<p class="${Array.from({ length: 5_000 }, (_, k) => `c${k}`).join(' ')} x">INJECT</p>`],
    ]
    for (const [css, html] of hides) {
      expect(visibleText(`<style>${css}</style>${W}${html}`), css).toBe(hello)
      // A style block after the text applies too, as in a mail app.
      expect(visibleText(`${W}${html}<style>${css}</style>`), css).toBe(hello)
    }
    expect(visibleText(`<html><head><style type="text/css">.pre{display:none}</style></head><body>${W}<span class="pre">INJECT</span></body></html>`)).toBe(hello)
    // The same rules as inline styles: a child shows again with its own value, from a rule or its style.
    expect(visibleText(`<style>.h{visibility:hidden} .v{visibility:visible}</style><div class="h">INJECT<span class="v">shown</span><b style="visibility:visible">too</b></div>`)).toBe('showntoo')
    expect(visibleText(`<style>.dark{background:#111}</style><div class="dark"><p style="color:#fff">dark mode</p></div>`)).toBe('dark mode')
    // A template's style block isn't applied.
    expect(visibleText(`<template><style>.d{display:none}</style></template>${W}<p class="d">shown</p>`)).toBe(`${hello}\n\nshown`)
    expect(visibleText(`<style>.a{} /* .d{display:none} */</style>${W}<p class="d">shown</p>`)).toBe(`${hello}\n\nshown`)
    // A rule that doesn't hide, or applies only on hover or focus, is no reason to stop reading.
    expect(visibleText(`<style>#outlook a{padding:0} .footer a{color:#333} a:hover{color:#fff} .b:focus:hover{display:none} u + .body .x{font-size:14px}</style>${W}<p class="footer"><a class="b" href="https://acme.test">help</a></p>`)).toBe(`${hello}\n\nhelp`)
    // A rule that hides with a selector MarkOS can't fully match hides what its last part (its subject) matches (review 6b round 8):
    // `div > p`, `p + p` and `div p` hide every p; `body .a` hides the .a; `.a .b` hides nothing here.
    for (const css of ['div > p{display:none}', 'p + p{opacity:0}', '.ok, div p{visibility:hidden}', 'p ~ p{display:none}']) {
      expect(visibleText(`<style>${css}</style>${W}<p class="a">INJECT</p>`), css).toBe('')
      expect(messageText({ html: `<style>${css}</style>${W}<p class="a">INJECT</p>`, text: 'My order is late' }), css).toBe('My order is late')
    }
    for (const css of ['body .a{display:none}', 'div>.a{display:none}', '[data-ogsc] .a{display:none!important}', 'u + .body .a{font-size:0}']) expect(visibleText(`<style>${css}</style>${W}<p class="a">INJECT</p>`), css).toBe(hello)
    for (const css of ['.a .b{display:none}', '} .x{display:none}']) expect(visibleText(`<style>${css}</style>${W}<p class="a">shown</p>`), css).toBe(`${hello}\n\nshown`)
    // One whose subject can't be matched (a pseudo-class or pseudo-element, an attribute operator other than =), or with an
    // escape, a comment or CSS nesting: unreadable, never guessed.
    for (const css of ['p:not(.ok){display:none}', 'p::first-line{color:transparent}', 'p:first-child{font-size:0}', '.x p:not(.ok){display:none}', 'div > [data-x^=y]{display:none}',
      '.a\\.b{display:none}', '.a/**/.b{display:none}', '.a{ & .b{display:none} }', '[data-x^=y]{display:none}', '.c :nth-child(2n + 1){display:none}', '.c [class~=a]{display:none}']) {
      expect(visibleText(`<style>${css}</style>${W}<p class="a">INJECT</p>`), css).toBe('')
      expect(messageText({ html: `<style>${css}</style>${W}<p class="a">INJECT</p>`, text: 'My order is late' }), css).toBe('My order is late')
    }
    // Too much style text, or too many selectors: unreadable, never half-read.
    expect(visibleText(`<style>${'.a{color:red}'.repeat(Math.ceil(MAX_SHEET_CHARS / 13) + 1)}</style>${W}`)).toBe('')
    expect(visibleText(`<style>${Array.from({ length: MAX_SHEET_SELECTORS + 1 }, (_, k) => `.c${k}`).join(',')}{color:red}</style>${W}`)).toBe('')
    expect(visibleText(`<style>${Array.from({ length: 500 }, (_, k) => `.c${k}`).join(',')}{color:red}</style>${W}`)).toBe(hello)
  })

  it('a rule that hides only some of the time (other media, @supports, @layer, <style media>) is never skipped silently: what it matches hides (review 6b rounds 7, 8)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    // The verifier's r7 shapes, and more: a rule that really hides hides what it matches here, always (round 8; it made the HTML unreadable in round 7).
    const blocks = ['@supports (display:block){.x{display:none}}', '@layer a{.x{display:none}}', '@container (min-width:1px){.x{display:none}}',
      '@media all and (min-width:1px){.x{display:none}}', '@media print{.x{display:none}}', '@media (prefers-color-scheme:dark){.x{font-size:0}}',
      '@media screen{@supports (display:grid){.x{visibility:hidden}}}', '@media only screen and (max-width:600px){p.x{opacity:0}}', '@scope (.a){.x{display:none}}',
      '@whatever x{.x{display:none}}', '@media print{div > .x{display:none}}', '@media print{.x{color:transparent}}']
    for (const css of blocks) {
      expect(visibleText(`<style>${css}</style>${W}<p class="x">INJECT</p>`), css).toBe(hello)
      // Its own style never shows it again, not even !important: over-hiding is the safe direction.
      expect(visibleText(`<style>${css}</style>${W}<p class="x" style="display:block!important;visibility:visible!important;opacity:1!important;font-size:16px!important;color:#000!important">INJECT</p>`), css).toBe(hello)
    }
    // Past four deep, a block isn't read rule by rule: unreadable when anything in it hides.
    expect(visibleText(`<style>${'@media screen{'.repeat(5)}.x{display:none}${'}'.repeat(5)}</style>${W}<p class="x">INJECT</p>`)).toBe('')
    for (const media of ['screen and (min-width:1px)', 'print', '(max-width:600px)', 'tv']) {
      expect(visibleText(`<style media="${media}">.x{display:none}</style>${W}<p class="x">INJECT</p>`), media).toBe(hello)
      // Read on its own: a stray brace in it can't reach the style blocks that apply.
      expect(visibleText(`<style media="${media}">} .x{display:none}</style>${W}<p class="x">INJECT</p>`), media).toBe(hello)
    }
    // Each style element is read on its own, as a browser reads it: an unclosed block, comment or string in one never swallows the next.
    for (const first of ['@font-face{', '@media print{', '/*', '.a{', '"', '@keyframes k{from{']) {
      expect(visibleText(`<style>${first}</style><style>.x{display:none}</style>${W}<p class="x">INJECT</p>`), first).toBe(hello)
    }
    // A responsive template: hiding rules for elements this message doesn't have, rules that don't hide,
    // @keyframes, @font-face and @page are no reason to stop reading; nor near-white in dark mode.
    const template = `<style>@media only screen and (max-width:600px){.content{font-size:16px!important}.hide-mobile{display:none!important}}
@media print{.no-print{display:none}} @supports (display:grid){.grid{display:grid}} @keyframes fade{from{opacity:0}to{opacity:1}}
@font-face{font-family:x;src:url(x.woff)} @page{margin:0} @media (prefers-color-scheme:dark){.dark-text{color:#ffffff!important}.dark-bg{background:#121212!important}}
@layer base{p{margin:0}}</style>`
    expect(visibleText(`${template}<div class="dark-bg"><p class="content dark-text">${hello}</p></div>`)).toBe(hello)
    expect(visibleText(`<style media="print">.no-print{display:none}</style><style media="(prefers-color-scheme:dark)">.t{color:#fff}</style><p class="t">${hello}</p>`)).toBe(hello)
    // Hover-only rules inside one are no reason either.
    expect(visibleText(`<style>@media print{.x:hover{display:none}}</style><p class="x">${hello}</p>`)).toBe(hello)
  })

  it('an element\'s own declaration of a property beats a style block\'s, unless only the block\'s is !important (review 6b round 7)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    // The verifier's r7 shape: a white link rule with the link's own blue.
    expect(visibleText(`<style>a{color:#fff}</style><p>Click <a href="#" style="color:#0066cc">here</a> to view order 555.</p>`)).toBe('Click here to view order 555.')
    const shows: Array<[string, string]> = [
      ['.x{display:none}', 'display:block'], ['.x{visibility:hidden}', 'visibility:visible'], ['.x{font-size:0}', 'font-size:14px'], ['.x{opacity:0}', 'opacity:1'],
      ['.x{color:transparent}', 'color:#333'], ['.x{color:#fff}', 'color:#00c !important'], ['.x{color:#fff!important}', 'color:#00c!important'],
      ['.x{height:0;overflow:hidden}', 'overflow:visible'], ['.x{height:0;overflow:hidden}', 'height:auto'], ['.x{left:-9999px}', 'left:auto'], ['.x{margin:-2000px}', 'margin:0 auto'],
    ]
    for (const [css, style] of shows) expect(visibleText(`<style>${css}</style>${W}<p class="x" style="${style}">shown</p>`), `${css} ${style}`).toBe(`${hello}\n\nshown`)
    // A value a browser drops overrides nothing; nor does a plain one over the block's !important.
    const hides: Array<[string, string]> = [
      ['.x{display:none}', 'display:bogus'], ['.x{color:#fff}', 'color:notacolor'], ['.x{font-size:0}', 'font-size:14'], ['.x{visibility:hidden}', 'visibility:shown'],
      ['.x{display:none!important}', 'display:block'], ['.x{color:#fff!important}', 'color:#00c'], ['.x{opacity:0}', 'opacity:var(--o)'],
      ['.x{height:0;overflow:hidden}', 'height:calc(0px)'], ['.x{display:none}', 'color:#000'],
      // Values a browser drops, though they look close: two display keywords, ones not every client has, auto or none where the property doesn't take it,
      // a length with no unit, a negative box, two overflow keywords.
      ['.x{display:none}', 'display:block none'], ['.x{display:none}', 'display:-ms-flexbox'], ['.x{display:none}', 'display:run-in'], ['.x{display:none}', 'display:ruby-base'],
      ['.x{max-height:0;overflow:hidden}', 'max-height:auto'], ['.x{height:0;overflow:hidden}', 'height:none'], ['.x{text-indent:-9999px}', 'text-indent:auto'],
      ['.x{height:0;overflow-y:hidden}', 'overflow-y:visible visible'], ['.x{left:-9999px}', 'left:5'], ['.x{margin:-2000px}', 'margin:5'],
      ['.x{width:0;overflow:hidden}', 'width:-5px'],
    ]
    for (const [css, style] of hides) expect(visibleText(`<style>${css}</style>${W}<p class="x" style="${style}">INJECT</p>`), `${css} ${style}`).toBe(hello)
  })

  it('a name such as constructor or __proto__ is no color, font size or background, inline or in a style block (review 6b round 8)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
      for (const prop of ['color', 'font-size', 'background', 'background-color', 'font']) {
        // A value a browser drops: the text shows, nothing throws.
        expect(visibleText(`<p style="${prop}:${name}">shown</p>`), `${prop}:${name}`).toBe('shown')
        expect(visibleText(`<style>p{${prop}:${name}}</style><p>shown</p>`), `${prop}:${name} sheet`).toBe('shown')
        expect(visibleText(`<style>.x{${prop}:${name}!important}</style><div class="x"><p>shown</p></div>`), `${prop}:${name} sheet !important`).toBe('shown')
      }
      expect(visibleText(`<font color="${name}">shown</font>`), name).toBe('shown')
      expect(visibleText(`<table bgcolor="${name}"><tr><td>shown</td></tr></table>`), name).toBe('shown')
      // Nor does it override a style block's hide, or make a background dark.
      expect(visibleText(`<style>.x{color:transparent}</style>${W}<p class="x" style="color:${name}">INJECT</p>`), name).toBe(hello)
      expect(visibleText(`<style>.x{font-size:0}</style>${W}<p class="x" style="font-size:${name}">INJECT</p>`), name).toBe(hello)
      expect(visibleText(`${W}<p style="color:#fff;background:${name}">INJECT</p>`), name).toBe(hello)
    }
  })

  it('an element\'s own value a browser drops never overrides a style block\'s hide: bare dots, mixed color separators, CSS-wide keywords (review 6b round 8)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    const hides: Array<[string, string]> = [
      // A CSS number never ends in a bare dot.
      ['.x{opacity:0}', 'opacity:1.'], ['.x{font-size:0}', 'font-size:16.px'], ['.x{text-indent:-9999px}', 'text-indent:0.px'], ['.x{height:0;overflow:hidden}', 'height:9.px'],
      ['.x{left:-9999px}', 'left:0.px'], ['.x{margin:-2000px}', 'margin:0.px'], ['.x{max-height:0;overflow:hidden}', 'max-height:20.em'], ['.x{opacity:0}', 'opacity:1.e0'],
      // Commas and spaces never mixed; commas only in rgb() and hsl(); legacy rgb all numbers or all percentages, legacy hsl's saturation and lightness percentages.
      ['.x{color:transparent}', 'color:rgb(0,0 0)'], ['.x{color:transparent}', 'color:rgb(0 0,0)'], ['.x{color:rgba(0,0,0,0)}', 'color:rgb(0/0/0)'],
      ['.x{color:transparent}', 'color:lab(0,0,0)'], ['.x{color:transparent}', 'color:oklch(0.5,0.1,10)'], ['.x{color:transparent}', 'color:hwb(0,0%,0%)'],
      ['.x{color:transparent}', 'color:rgb(0,0,0 / 1)'], ['.x{color:transparent}', 'color:rgb(0%,0,0)'], ['.x{color:transparent}', 'color:hsl(0,0,0)'],
      ['.x{color:transparent}', 'color:rgb(none,0,0)'], ['.x{color:transparent}', 'color:rgb(1.,0,0)'], ['.x{color:transparent}', 'color:rgb(0deg 0 0)'],
      ['.x{color:transparent}', 'color:rgb(0 0)'], ['.x{color:transparent}', 'color:rgb(0,0,0,0,0)'],
    ]
    // inherit, initial, unset, revert and revert-layer never override: fail safe.
    for (const kw of ['inherit', 'initial', 'unset', 'revert', 'revert-layer']) {
      hides.push(['.x{opacity:0}', `opacity:${kw}`], ['.x{display:none}', `display:${kw}`], ['.x{visibility:hidden}', `visibility:${kw}`], ['.x{color:transparent}', `color:${kw}`],
        ['.x{font-size:0}', `font-size:${kw}`], ['.x{height:0;overflow:hidden}', `height:${kw}`], ['.x{left:-9999px}', `left:${kw}`], ['.x{color:#fff}', `color:${kw}`])
    }
    for (const [css, style] of hides) expect(visibleText(`<style>${css}</style>${W}<p class="x" style="${style}">INJECT</p>`), `${css} ${style}`).toBe(hello)
    // Values every client takes still override.
    const shows: Array<[string, string]> = [
      ['.x{opacity:0}', 'opacity:.5'], ['.x{opacity:0}', 'opacity:1.0'], ['.x{font-size:0}', 'font-size:16.5px'], ['.x{height:0;overflow:hidden}', 'height:.5em'],
      ['.x{color:transparent}', 'color:rgb(0,0,0)'], ['.x{color:transparent}', 'color:rgb(0 0 0)'], ['.x{color:transparent}', 'color:rgb(0 0 0 / 1)'], ['.x{color:transparent}', 'color:rgba(0, 0, 0, 1)'],
      ['.x{color:transparent}', 'color:rgb(10%,20%,30%)'], ['.x{color:transparent}', 'color:hsl(0,0%,20%)'], ['.x{color:transparent}', 'color:hsl(120deg 50% 20% / 0.9)'],
      ['.x{color:transparent}', 'color:lab(20 0 0)'], ['.x{color:transparent}', 'color:oklch(0.3 0.1 10)'], ['.x{color:transparent}', 'color:hwb(0 0% 80%)'], ['.x{color:transparent}', 'color:rgb(none 0 0)'],
    ]
    for (const [css, style] of shows) expect(visibleText(`<style>${css}</style>${W}<p class="x" style="${style}">shown</p>`), `${css} ${style}`).toBe(`${hello}\n\nshown`)
  })

  it('a background is dark only when its whole value is a color, or a background shorthand MarkOS reads whole (review 6b round 8)', () => {
    const W = '<p>Hello, my order is late.</p>'
    const hello = 'Hello, my order is late.'
    // A color name inside a value a browser drops is no dark background.
    for (const bg of ['background:black-ish', 'background:blackish', 'background:black bogus', 'background:url(black.png)', 'background:#000 1.px', 'background:var(--x, #000)',
      'background:url(a.png) black, url(b.png)', 'background:navy(1)', 'background-color:navy-x', 'background-color:#000 url(a.png)', 'background:rgb(0,0 0)', 'background:url(a.png #000',
      // Each part once, by the shorthand's grammar: two colors, a size with no position and slash, a part twice, too many lengths.
      'background:black black', 'background:black/white', 'background:black cover', 'background:black fixed fixed', 'background:black 1px 2px 3px 4px 5px',
      'background:url(a) url(b) black', 'background:black / cover', 'background:black no-repeat repeat repeat', 'background:black left left', 'background:black padding-box border-box text']) {
      expect(visibleText(`${W}<div style="color:#fff;${bg}">INJECT</div>`), bg).toBe(hello)
      expect(visibleText(`<style>.x{color:#fff}</style>${W}<div class="x" style="${bg}">INJECT</div>`), `${bg} sheet`).toBe(hello)
    }
    // An element's own background with no color lets the block's dark one go.
    expect(visibleText(`<style>.x{background:#000;color:#fff}</style>${W}<div class="x" style="background:none">INJECT</div>`)).toBe(hello)
    // Real shorthands still read as dark.
    for (const bg of ['background:#000', 'background:black', 'background:url(x.png) #000 no-repeat center / cover', 'background:#111 url(a.png)', 'background:linear-gradient(#111, #333)',
      'background:rgb(0 0 0)', 'background:navy', 'background-color:#1a1a2e', 'background:url(a.png) no-repeat, #222', 'background:-webkit-linear-gradient(top, #111 0%, #333 100%)',
      'background:url(x) center/cover no-repeat #000', 'background:#000 right 10px top 5px / 50% auto repeat-x fixed padding-box content-box', 'background:#000 no-repeat repeat']) {
      expect(visibleText(`${W}<div style="color:#fff;${bg}">shown</div>`), bg).toBe(`${hello}\n\nshown`)
    }
  })

  it('a hiding rule MarkOS can\'t fully match hides what its subject matches and nothing else, so responsive and dark-mode mail stays readable (review 6b round 8)', () => {
    const receipt = '<table class="container"><tr><td style="color:#333">Hi Sam, thanks for your order #10442. Total $48.20.</td></tr></table>'
    const text = 'Hi Sam, thanks for your order #10442. Total $48.20.'
    // Outlook dark mode's logo swap, on a receipt with no text part: the text remains, only the matched element hides.
    const ogsc = '<style>[data-ogsc] .light-img{display:none!important}</style>'
    expect(messageText({ html: `${ogsc}<div class="light-img">Acme light logo</div>${receipt}` })).toBe(text)
    expect(messageText({ html: `${ogsc}<img class="light-img" src="l.png" alt="Acme light logo">${receipt}` })).toBe(text)
    expect(messageText({ html: `${ogsc}${receipt}` })).toBe(text)
    // A descendant hide in a phone-width block.
    const mobile = '<style>@media (max-width:600px){.footer .hide-mobile{display:none!important}}</style>'
    expect(messageText({ html: `${mobile}${receipt}<div class="footer"><p class="hide-mobile">Desktop sidebar</p><p>Acme Inc</p></div>` })).toBe(`${text}\n\nAcme Inc`)
    expect(messageText({ html: `${mobile}${receipt}` })).toBe(text)
    expect(messageText({ html: `<style>@media (prefers-color-scheme:dark){.header .light-img{display:none!important}}</style>${receipt}` })).toBe(text)
    // The verifier's r8 legit shapes: a simple selector in a phone-width or dark-mode block hides what it matches; the rest reads.
    expect(messageText({ html: `<style>@media only screen and (max-width:600px){.hide-mobile{display:none!important}}</style>${receipt}<table><tr><td class="hide-mobile">Desktop-only sidebar</td></tr></table>` })).toBe(text)
    expect(messageText({ html: `<style>.dark-img{display:none}@media (prefers-color-scheme:dark){.dark-img{display:block!important}.light-img{display:none!important}}</style><img class="light-img" alt="Acme"><img class="dark-img" alt="Acme">${receipt}` })).toBe(text)
    expect(messageText({ html: `<style>@media (max-width:600px){.pre{display:none!important}}</style><div class="pre">preheader text</div>${receipt}` })).toBe(text)
    // The subject is the last part, found outside brackets, parentheses and quotes.
    expect(visibleText(`<style>p[title="a .b"]{display:none}</style><p class="b">shown</p>`)).toBe('shown')
    expect(visibleText(`<style>div[title="a .b"] p{display:none}</style><p class="b">INJECT</p><p>INJECT</p>`)).toBe('')
    expect(visibleText(`<style>.c:not(.a .b){display:none}</style><p class="b">INJECT</p>`)).toBe('')
    expect(visibleText(`<style>.c:is(.a, .b) .d{display:none}</style><p class="b">shown</p><p class="d">INJECT</p>`)).toBe('shown')
    expect(visibleText(`<style>.a>.b+.c~.d{display:none}</style><p class="b">shown</p><p class="d">INJECT</p>`)).toBe('shown')
    // Hover and focus on the subject: never at rest, so ignored.
    expect(visibleText(`<style>.a .x:hover{display:none} .a > .x:focus{opacity:0}</style><p class="x">shown</p>`)).toBe('shown')
    // A rule that doesn't hide is ignored whatever its selector; white alone still doesn't count (round 7).
    expect(visibleText(`<style>.a .x{color:#fff} @media (max-width:600px){.a .x{color:#ffffff!important}}</style><p class="x">shown</p>`)).toBe('shown')
  })

  it('a zero box hides only when it clips; a closed details shows its summary; a closed dialog nothing', () => {
    expect(visibleText('<div style="max-height:0">shown</div>')).toBe('shown')
    expect(visibleText('<div style="height:0">shown</div>')).toBe('shown')
    expect(visibleText('<div style="max-height:0;overflow:hidden">x</div>ok')).toBe('ok')
    expect(visibleText('<div style="max-height:0;overflow-y:hidden">x</div>ok')).toBe('ok')
    expect(visibleText('<details><summary>Order</summary>x</details>ok')).toBe('Order\n\nok')
    expect(visibleText('<details open><summary>Order</summary>shown</details>')).toBe('Order\nshown')
    expect(visibleText('<dialog>x</dialog>ok<dialog open>shown</dialog>')).toBe('ok\nshown')
    // Half opacity doesn't hide by itself; the walk multiplies it down the tree (Slice 7c-5, D110).
    expect(seen({ tagName: 'div', attrs: [{ name: 'style', value: 'opacity: 0.5' }] })).toEqual({ gone: false, alpha: 0.5 })
  })

  it('never shows head, title, script, style, template, comments, iframes, svg or a select', () => {
    expect(visibleText('<head><title>T</title><style>p{}</style></head><!-- c --><script>s</script><template>t</template><iframe>i</iframe><svg><text>v</text></svg><select><option>o</option></select>Body')).toBe('Body')
  })

  it('keeps lines and paragraphs readable: blocks, br, cells and image alt text', () => {
    expect(visibleText('<p>a</p><p>b</p>')).toBe('a\n\nb')
    expect(visibleText('a<br>b<br/>c')).toBe('a\nb\nc')
    expect(visibleText('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>')).toBe('a b\n\nc')
    expect(visibleText('<p>Hi <img alt="logo" src="x"> there</p>')).toBe('Hi logo there')
    expect(visibleText('<p>I need help &amp; a refund</p>')).toBe('I need help & a refund')
    expect(visibleText('<p>a</p>\n\n\n\n<p>b</p>')).toBe('a\n\nb')
    expect(visibleText('<div style="display:none"><img alt="x"></div><img alt="shown">')).toBe('shown')
  })

  it('deep trees cost nothing: the walk never recurses', () => {
    const t0 = performance.now()
    expect(visibleText(`${'<div>'.repeat(50_000)}deep${'</div>'.repeat(50_000)}`)).toBe('deep')
    expect(visibleText(`${'<span>'.repeat(60_000)}deep`)).toBe('deep')
    expect(performance.now() - t0).toBeLessThan(budget(5_000))
  })
})

describe('HTML that shows (almost) nothing falls back to the plain part', () => {
  it('uses the plain part when the HTML shows fewer than MIN_HTML_CHARS letters and digits and the plain part has more', () => {
    expect(MIN_HTML_CHARS).toBe(5)
    expect(messageText({ html: '<div style="display:none">x</div>', text: 'My order failed' })).toBe('My order failed')
    expect(messageText({ html: '<img src="logo.png">', text: 'My order failed' })).toBe('My order failed')
    expect(messageText({ html: '<p>Hi</p>', text: 'Hi, my order failed' })).toBe('Hi, my order failed')
    expect(messageText({ html: '<p>Hi ‍ — !</p>', text: 'Hi, my order failed' })).toBe('Hi, my order failed')
    // An MJML-style layout that once hid its body: the plain part is there to fall back to.
    expect(messageText({ html: '<table><tr><td style="font-size:0"><div style="font-size:2em">My order failed</div></td></tr></table>', text: 'My order failed' })).toBe('My order failed')
  })

  it('keeps the HTML when it shows a word or more, when the plain part has no more, or when there is no plain part', () => {
    expect(messageText({ html: '<p>Hello</p>', text: 'Hello, and a much longer plain part' })).toBe('Hello')
    expect(messageText({ html: '<p>Hi</p>', text: 'Yo' })).toBe('Hi')
    expect(messageText({ html: '<p>Hi</p>' })).toBe('Hi')
    expect(messageText({ html: '<div hidden>x</div>' })).toBe('')
    expect(messageText({ html: '<div hidden>x</div>', text: '   ' })).toBe('')
  })
})

describe('the walk against expected results, on random HTML', () => {
  it('well-formed trees whose visible words the generator knows', () => {
    const rnd = random(20261202)
    const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]
    const TAGS = ['div', 'span', 'b', 'i', 'em', 'strong', 'font', 'small', 'section', 'blockquote', 'center', 'u']
    // Each style, with what it does: 'gone' hides the subtree; v/c set visibility and color; f gives
    // the font size in px from the parent's (review 6b round 6: under 3px hides).
    type Size = (parent: number) => number
    const STYLES: Array<[string, { gone?: true; v?: boolean; f?: Size; c?: boolean }]> = [
      ['', {}], ['', {}], ['', {}], ['display:none', { gone: true }], ['opacity:0', { gone: true }], ['max-height:0;overflow:hidden', { gone: true }],
      ['position:absolute;left:-9999px', { gone: true }], ['text-indent:-9999px', { gone: true }], ['height:0', {}], ['margin-left:-120px', {}],
      ['visibility:hidden', { v: false }], ['visibility:visible', { v: true }], ['font-size:0', { f: () => 0 }], ['font-size:0px', { f: () => 0 }],
      ['font-size:14px', { f: () => 14 }], ['font-size:12pt', { f: () => 16 }], ['font-size:2em', { f: p => p * 2 }], ['font-size:120%', { f: p => p * 1.2 }],
      ['font-size:0.1em', { f: p => p * 0.1 }], ['font-size:15%', { f: p => p * 0.15 }], ['font-size:2px', { f: () => 2 }], ['font-size:1.5pt', { f: () => 2 }],
      ['font-size:x-small', { f: () => 10 }], ['font-size:smaller', { f: p => p / 1.2 }], ['font-size:1rem', { f: () => 16 }], ['font-size:0.2rem', { f: () => 3.2 }], ['color:transparent', { c: false }],
      ['color:#333', { c: true }], ['color:inherit', {}], ['display:block', {}], ['opacity:0.8', {}],
      // Invalid values a browser drops: they never cancel a hide, and never show again.
      ['display:none;display:bogus', { gone: true }], ['display:block;display:none', { gone: true }], ['opacity:0;opacity:x', { gone: true }],
      ['visibility:hidden;visibility:x', { v: false }], ['visibility:visible;visibility:x', { v: true }], ['font-size:0;font-size:x', { f: () => 0 }],
      ['font-size:14', {}], ['font-size:x', {}], ['color:bogus', {}], ['visibility:bogus', {}],
      ['color:rgb(bogus)', {}], ['color:#12345', {}], ['font-size:14px bogus', {}], ['visibility:visible bogus', {}],
      // The font shorthand sets the size; a function in a property that hides hides.
      ['font:0/0 a', { f: () => 0 }], ['font:bold 14px/1.4 Arial', { f: () => 14 }], ['font:700 12pt Georgia', { f: () => 16 }],
      ['display:var(--x,none)', { gone: true }], ['opacity:calc(0)', { gone: true }], ['visibility:var(--x)', { gone: true }],
      ['font-size:calc(0px)', { f: () => 0 }], ['font-size:clamp(12px, 2vw, 18px)', {}], ['margin-left:calc(-9999px)', { gone: true }],
    ]
    const ATTRS: Array<[string, boolean]> = [['', false], ['', false], ['', false], [' hidden', true], [' aria-hidden="true"', false], [' aria-hidden="false"', false]]
    let n = 0
    for (let c = 0; c < 3000; c++) {
      const expected = new Set<string>()
      const build = (depth: number, on: { v: boolean; f: number; c: boolean }, hidden: boolean): string => {
        let s = ''
        const count = 1 + Math.floor(rnd() * 3)
        for (let k = 0; k < count; k++) {
          if (depth > 4 || rnd() < 0.35) {
            const w = `W${n++}`
            if (!hidden && on.v && on.f >= 3 && on.c) expected.add(w)
            s += ` ${w} `
            continue
          }
          const tag = pick(TAGS)
          const [style, does] = pick(STYLES)
          const [attr, hides] = pick(ATTRS)
          const next = { v: does.v ?? on.v, f: does.f ? does.f(on.f) : on.f, c: does.c ?? on.c }
          s += `<${tag}${attr}${style ? ` style="${style}"` : ''}>${build(depth + 1, next, hidden || hides || !!does.gone)}</${tag}>`
        }
        return s
      }
      const html = build(0, { v: true, f: 16, c: true }, false)
      expect([...ourWords(html)].sort(), html).toEqual([...expected].sort())
    }
  })

  it('a few thousand random tag-soup cases match the reference walk', () => {
    const rnd = random(5)
    const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]
    const NAMES = ['div', 'p', 'span', 'b', 'i', 'font', 'a', 'td', 'tr', 'table', 'tbody', 'th', 'caption', 'li', 'ul', 'ol', 'h1', 'h2', 'form', 'center', 'blockquote', 'section', 'dd', 'dl', 'noscript', 'select', 'option', 'button', 'head', 'body', 'html', 'template', 'nobr', 'em', 'pre', 'xmp', 'title', 'style', 'svg', 'math', 'desc', 'foreignObject', 'colgroup', 'col', 'br', 'img', 'hr', 'object', 'marquee', 'label', 'small', 'strong', 'u', 'frameset', 'textarea', 'listing', 'menu', 'address', 'dt', 'ruby', 'rt', 'rp', 'image', 'input', 'keygen', 'area', 'wbr', 'applet', 'plaintext', 'iframe', 'noembed', 'header', 'main', 'figure', 'details', 'summary', 'dialog', 'search', 'hgroup', 'optgroup', 'mi', 'annotation-xml', 'frame', 'base', 'link', 'meta', 'script']
    const HIDE = [' hidden', ' style="display:none"', ' aria-hidden="true"', '', '', ' open']
    const token = (k: number) => {
      const r = rnd()
      if (r < 0.45) return `<${pick(NAMES)}${rnd() < 0.4 ? pick(HIDE) : ''}${rnd() < 0.05 ? '/' : ''}>`
      if (r < 0.8) return `</${pick(NAMES)}>`
      if (r < 0.85) return pick(['<!--', '-->', '<!---->', '<!-->', '--!>', '<![CDATA[', ']]>', '<?x>', '</>', '<!x>'])
      return ` W${k} `
    }
    let read = 0
    for (let c = 0; c < 4000; c++) {
      let html = ''
      const len = 2 + Math.floor(rnd() * 8)
      for (let k = 0; k < len; k++) html += token(k)
      html += ' W99 '
      const want = referenceWords(html)
      if (want.size) read++
      expect([...ourWords(html)].sort(), html).toEqual([...want].sort())
    }
    // Most cases still show words, so the comparison is never vacuous.
    expect(read).toBeGreaterThan(2000)
  })
})

// Slice 7c-5 (D110): the hidden-text follow-ups 6b logged (departures-6b items 101, 102, 109). Each
// errs toward hiding, as 6b did; each `it` failed on the code before 7c-5 (departures-7c item 72).
describe('Support follow-ups (D110): fewer hidden-text tricks reach the AI', () => {
  const W = '<p>Hello, my order is late.</p>'
  const hello = 'Hello, my order is late.'
  const hidden = (html: string) => expect(visibleText(`${W}${html}`), html).toBe(hello)
  const shown = (html: string) => expect(visibleText(`${W}${html}`), html).toContain('KEEP')

  it('opacity multiplies down the tree: 0.3 inside 0.3 hides, and a child can never undo it', () => {
    hidden('<div style="opacity:0.3"><p style="opacity:0.3">INJECT</p></div>')
    hidden('<div style="opacity:30%"><div><p style="opacity:.3">INJECT</p></div></div>')
    hidden('<div style="opacity:0.3"><p style="filter:opacity(30%)">INJECT</p></div>')
    hidden('<style>.a{opacity:.3}</style><div class="a"><div class="a">INJECT</div></div>')
    hidden('<div style="opacity:0.2"><div style="opacity:0.45"><p style="opacity:1">INJECT</p></div></div>')
    // Faded, not gone: 0.5 inside 0.5 still reads.
    shown('<div style="opacity:0.5"><p style="opacity:0.5">KEEP</p></div>')
  })

  it('scale() other than 0 hides text it shrinks under 3px', () => {
    for (const t of ['scale(0.1)', 'scale(0.1, 1)', 'scaleY(0.05)', 'scaleX(.1)', 'scale3d(0.1, 0.1, 1)', 'scale(0.4) scale(0.4)', 'scale(10%)', 'rotate(10deg) scale(-0.1)']) {
      hidden(`<p style="transform:${t}">INJECT</p>`)
    }
    // Small and still readable, or mirrored: shown.
    for (const t of ['scale(0.8)', 'scale(-1)', 'scale(1.5)', 'rotate(5deg)']) shown(`<p style="transform:${t}">KEEP</p>`)
    // A big font shrunk a little still reads; a small one shrunk the same way doesn't.
    shown('<p style="font-size:48px;transform:scale(0.1)">KEEP</p>')
    hidden('<p style="font-size:12px;transform:scale(0.2)">INJECT</p>')
  })

  it('matrix() and matrix3d() that shrink or move text away hide it', () => {
    for (const t of ['matrix(0.1, 0, 0, 0.1, 0, 0)', 'matrix(1, 0, 0, 0.05, 0, 0)', 'matrix(1, 0, 0, 1, -9999, 0)', 'matrix(1, 0, 0, 1, 0, -500)',
      'matrix3d(0.1,0,0,0,0,0.1,0,0,0,0,1,0,0,0,0,1)', 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,-9999,0,0,1)']) {
      hidden(`<p style="transform:${t}">INJECT</p>`)
    }
    shown('<p style="transform:matrix(1, 0, 0, 1, 0, 0)">KEEP</p>')
    shown('<p style="transform:matrix(0.9, 0.1, -0.1, 0.9, 10, 10)">KEEP</p>')
  })

  it('the scale, translate and zoom properties hide like their transform twins', () => {
    for (const s of ['scale:0', 'scale:0.1', 'scale:10%', 'scale:1 0.05', 'translate:-9999px', 'translate:0 -9999px', 'translate:-200% 0', 'zoom:0.1', 'zoom:5%']) {
      hidden(`<p style="${s}">INJECT</p>`)
    }
    for (const s of ['scale:1', 'scale:0.9', 'translate:10px 0', 'zoom:1', 'zoom:normal', 'zoom:90%']) shown(`<p style="${s}">KEEP</p>`)
  })

  it('content-visibility:hidden hides what is inside', () => {
    hidden('<div style="content-visibility:hidden"><p>INJECT</p></div>')
    hidden('<style>.x{content-visibility:hidden}</style><div class="x">INJECT</div>')
    shown('<div style="content-visibility:auto">KEEP</div>')
  })

  it('-webkit-text-fill-color paints the text: see-through or near-white hides it, and a child\'s color can\'t undo it', () => {
    for (const f of ['transparent', '#fff', 'rgba(0,0,0,0)', 'white']) hidden(`<p style="-webkit-text-fill-color:${f}">INJECT</p>`)
    // It is inherited and painted over color, so a child's dark color still paints near-white.
    hidden('<div style="-webkit-text-fill-color:#fff"><p style="color:#000">INJECT</p></div>')
    hidden('<style>.x{-webkit-text-fill-color:transparent}</style><p class="x">INJECT</p>')
    shown('<p style="-webkit-text-fill-color:#111">KEEP</p>')
    shown('<p style="-webkit-text-fill-color:currentcolor">KEEP</p>')
    shown('<div style="background:#000;-webkit-text-fill-color:#fff">KEEP</div>')
  })

  it('clip-path polygons with no area and four-value insets that clip it all hide', () => {
    for (const c of ['polygon(0 0, 0 0, 0 0)', 'polygon(0 0, 100% 0, 50% 0)', 'polygon(0px 0px, 0px 100px, 0px 50px)', 'inset(0 0 100% 0)', 'inset(0 50% 0 50%)', 'inset(10% 0 90% 0)', 'inset(0 100% 0 0 round 4px)']) {
      hidden(`<p style="clip-path:${c}">INJECT</p>`)
    }
    for (const c of ['polygon(0 0, 100% 0, 100% 100%, 0 100%)', 'polygon(50% 0, 100% 100%, 0 100%)', 'inset(0 0 10% 0)', 'inset(5px)']) shown(`<p style="clip-path:${c}">KEEP</p>`)
  })

  it('near-white text under a condition a desktop matches hides (@media screen and (min-width:1px), @supports a mail app has)', () => {
    for (const css of ['@media screen and (min-width:1px){.x{color:#fff}}', '@media only screen and (min-width: 480px){.x{color:#fefefe}}', '@media (min-width:1px){.x{-webkit-text-fill-color:#fff}}',
      '@supports (display:block){.x{color:#fff}}', '@media screen and (min-device-width:1px), print{.x{color:#fff}}']) {
      hidden(`<style>${css}</style><p class="x">INJECT</p>`)
    }
    hidden('<style media="screen and (min-width:1px)">.x{color:#fff}</style><p class="x">INJECT</p>')
    // Dark mode and phone widths are what a desktop doesn't see: near-white there still reads.
    for (const css of ['@media (prefers-color-scheme:dark){.x{color:#fff}}', '@media (max-width:600px){.x{color:#fff}}', '@media print{.x{color:#fff}}']) {
      shown(`<style>${css}</style><p class="x">KEEP</p>`)
    }
    // On a dark background, near-white reads.
    shown('<style>@media screen and (min-width:1px){.x{color:#fff}}</style><div style="background:#111"><p class="x">KEEP</p></div>')
    // Fix round 1 (departures-7c item 83): the rule's own dark background makes it a brand button, not a hide.
    for (const css of ['@media screen and (min-width:600px){.x{color:#fff;background:#06c}}', '@supports (display:block){.x{color:#fff;background:#222}}',
      '@media screen and (min-width:1px){.x{background-color:#000;-webkit-text-fill-color:#fff}}']) {
      shown(`<style>${css}</style><p class="x">KEEP</p>`)
    }
    // A light background of its own is still a hide.
    hidden('<style>@media screen and (min-width:600px){.x{color:#fff;background:#fafafa}}</style><p class="x">INJECT</p>')
  })

  it('a hide split across a conditional rule and the element hides', () => {
    hidden('<style>@supports (display:block){.x{height:0}}</style><p class="x" style="overflow:hidden">INJECT</p>')
    hidden('<style>@media print{.x{overflow:hidden}}</style><p class="x" style="max-height:0">INJECT</p>')
    hidden('<style>@media (max-width:600px){.x{max-height:0}} .x{overflow:hidden}</style><p class="x">INJECT</p>')
    hidden('<style>@media (prefers-color-scheme:dark){.x{opacity:.3}}</style><div style="opacity:.3"><p class="x">INJECT</p></div>')
    hidden('<style>@media (max-width:600px){.x{font-size:50%}}</style><div style="font-size:5px"><p class="x">INJECT</p></div>')
    // A conditional rule never shows text again: only its hiding facts count.
    hidden('<style>@media (min-width:1px){.x{color:#000;visibility:visible;font-size:16px}}</style><div style="color:#fff"><div style="visibility:hidden"><p class="x">INJECT</p></div></div>')
  })
})

describe('still linear at 256 KB', () => {
  const K = 262_144
  const fill = (head: string, body: string, k = K) => { let s = head; while (s.length < k) s += body; return s }
  it('formatting reopened around every paragraph shows nothing, quickly, instead of growing with the square', () => {
    // A <b> with its own attributes, thousands of times, then a paragraph after paragraph: each
    // paragraph would reopen every <b> (millions of elements at 32 KB).
    const attack = (k: number) => { let s = '<p>'; let i = 0; while (s.length < k / 3) s += `<b a=${i++}>`; return fill(s, '<p>x', k) }
    const ms = (k: number) => { const t0 = performance.now(); expect(visibleText(attack(k))).toBe(''); return performance.now() - t0 }
    ms(K / 4)
    const quarter = ms(K / 4)
    const full = ms(K)
    expect(full).toBeLessThan(budget(2_000))
    // Doubling twice costs about four times as much, not sixteen.
    expect(full).toBeLessThan(Math.max(quarter * 10, 200))
  })

  it('real mail with formatting reopened in each paragraph is well inside the budget', () => {
    const word = `<p><b><i><u>${'<p>A line of the message.'.repeat(400)}`
    expect(visibleText(word)).toContain('A line of the message.')
  })

  it('style values the walk reads with patterns cost under a second: one long style, or many just under the cap, with and without a noscript (review 6b round 6)', () => {
    const rep = (x: string, k: number) => x.repeat(Math.ceil(k / x.length)).slice(0, k)
    // The verifier's shapes (r6 perf2 and perf3): long runs of white space, zeros, digits or calls inside one value.
    const values: Record<string, (k: number) => string> = {
      translate: k => `transform:${rep('translate(', k)}`, translateDigits: k => `transform:${rep('translate(1', k)}`,
      translateMinus: k => `transform:translate(-${' '.repeat(k)}x`, fontSpaces: k => `font:a${' '.repeat(k)}b`,
      fontTabs: k => `font:a${'\t'.repeat(k)}b`, fontNbsp: k => `font:a${'\u00a0'.repeat(k)}b`, fontEmSpace: k => `font:a${'\u2003'.repeat(k)}b`,
      fontSlash: k => `font: a${' '.repeat(k)}/`, marginSpaces: k => `margin:1px${' '.repeat(k)}2px`,
      filterOpacity: k => `filter:${rep('opacity( ', k)}`, filterOpacitySpaces: k => `filter:opacity(${' '.repeat(k)}x`,
      scaleSpaces: k => `transform:scale(${' '.repeat(k)}x`, scaleZeros: k => `transform:scale(${'0'.repeat(k)}x`,
      circleSpaces: k => `clip-path:circle(${' '.repeat(k)}x`, circleZeros: k => `clip-path:circle(${'0'.repeat(k)}x`,
      minusSpaces: k => `margin-left:calc(${rep('- ', k)})`, calcMinusSpaces: k => `font-size:calc(1px -${' '.repeat(k)}x)`,
      digits: k => `left:${'1'.repeat(k)}x`, digitsDot: k => `left:${'1'.repeat(k)}.x`, important: k => `color:red!${' '.repeat(k)}x`,
      // Slice 7c-5 (D110): the new readers.
      matrixArgs: k => `transform:matrix(${rep('1,', k)}`, matrixMany: k => `transform:${rep('matrix(1,0,0,1,0,0) ', k)}`, scaleMany: k => `transform:${rep('scale(0.99) ', k)}`,
      matrixOpen: k => `transform:${rep('matrix3d(', k)}`, scaleProp: k => `scale:${rep('1 ', k)}`, translateProp: k => `translate:${rep('-1', k)}`,
      zoomDigits: k => `zoom:${'1'.repeat(k)}`, polygon: k => `clip-path:polygon(${rep('0 0,', k)}0 0)`, polygonOpen: k => `clip-path:polygon(${rep('1px 2%,', k)}`,
      insetSpaces: k => `clip-path:inset(0${' '.repeat(k)}`, insetRound: k => `clip-path:inset(${rep('0 round ', k)})`, fill: k => `-webkit-text-fill-color:${rep('rgb(', k)}`,
      filterMany: k => `filter:${rep('opacity(0.99)', k)}`, contentVisibility: k => `content-visibility:${'h'.repeat(k)}`,
    }
    const one = (v: string) => `<div style="${v}">x</div>`
    for (const [what, value] of Object.entries(values)) {
      const shapes = {
        long: one(value(K - 40)),
        // Many styles just under the cap, so each is read.
        many: rep(one(value(MAX_STYLE_CHARS - 40)), K),
        // A noscript makes the walk run three times.
        noscript: `<noscript></noscript>${one(value(K - 60))}`,
        noscriptMany: `<noscript></noscript>${rep(one(value(MAX_STYLE_CHARS - 40)), K)}`,
      }
      for (const [how, html] of Object.entries(shapes)) {
        const t0 = performance.now()
        messageText({ html })
        expect(performance.now() - t0, `${what} ${how}`).toBeLessThan(budget(1_000))
      }
    }
    // A style longer than the cap hides: reading it would cost time, never text.
    expect(visibleText(`<p>Hi there</p><div style="color:red;${' '.repeat(MAX_STYLE_CHARS)}">INJECT</div>`)).toBe('Hi there')
    expect(visibleText(`<p>Hi there</p><div style="color:red;${' '.repeat(MAX_STYLE_CHARS - 20)}">shown</div>`)).toBe('Hi there\n\nshown')
  })

  it('style blocks cost under a second at 256 KB: many rules, many elements, long selectors (review 6b round 6)', () => {
    const rules = (n: number, f: (k: number) => string) => Array.from({ length: n }, (_, k) => f(k)).join('')
    const many = (body: string) => body.repeat(Math.ceil(K / 2 / body.length))
    const shapes: Record<string, string> = {
      classRules: `<style>${rules(3000, k => `.c${k}{color:red}`)}</style>${many('<p class="c1 c2 c3 c4">x</p>')}`,
      sameBucket: `<style>${rules(3000, k => `.a.b${k}{color:red}`)}</style>${many('<p class="a">x</p>')}`,
      anyRules: `<style>${rules(3000, () => '*{color:red}')}</style>${many('<b>x</b>')}`,
      tagRules: `<style>${rules(3000, () => 'b{color:red}')}</style>${many('<b>x</b>')}`,
      longSelector: `<style>.a${':hover'.repeat(15_000)}{display:none}</style><p>x</p>`,
      longCompound: `<style>${'.a'.repeat(45_000)}{display:none}</style>${many('<p class="a">x</p>')}`,
      manyClasses: `<style>.z{display:none}</style>${many(`<p class="${'a '.repeat(200)}z">x</p>`)}`,
      strings: `<style>.a{content:"${'{'.repeat(90_000)}"}</style><p>x</p>`, comments: `<style>${'/*'.repeat(45_000)}</style><p>x</p>`,
      unclosed: `<style>${'.a{'.repeat(30_000)}</style><p>x</p>`, media: `<style>${'@media screen{'.repeat(7_000)}.a{display:none}</style><p class="a">x</p>`,
      atRules: `<style>${'@x'.repeat(45_000)}</style><p>x</p>`, escapes: `<style>${'\\'.repeat(90_000)}</style><p>x</p>`,
      noscript: `<noscript></noscript><style>${rules(3000, k => `.c${k}{color:red}`)}</style>${many('<p class="c1 c2">x</p>')}`,
      // Slice 7c-5 (D110): long conditions, and many partial hides under them matched by many elements.
      mediaQueries: `<style>@media ${'screen and (min-width:1px), '.repeat(3_000)}print{.a{height:0}}</style>${many('<p class="a">x</p>')}`,
      mediaFeatures: `<style>@media screen${' and (min-width:1px)'.repeat(4_000)}{.a{color:#fff}}</style>${many('<p class="a">x</p>')}`,
      supports: `<style>@supports ${'(display:block) and '.repeat(4_000)}(color:red){.a{height:0}}</style>${many('<p class="a" style="overflow:hidden">x</p>')}`,
      partialRules: `<style>@media (max-width:600px){${rules(3000, k => `.c${k}{max-height:0;opacity:.9}`)}}</style>${many('<p class="c1 c2 c3 c4">x</p>')}`,
    }
    for (const [what, html] of Object.entries(shapes)) {
      const t0 = performance.now()
      messageText({ html })
      expect(performance.now() - t0, what).toBeLessThan(budget(1_000))
    }
  })

  it('a long value in a style block applied to every element costs once, not once per element (review 6b round 7)', () => {
    // The verifier's r7 shapes: one rule with a long value, matched by tens of thousands of elements.
    const near = MAX_SHEET_DECL_CHARS - 20
    const rep = (x: string, k: number) => x.repeat(Math.ceil(k / x.length)).slice(0, k)
    const values: Record<string, (k: number) => string> = {
      margin: k => `margin:${rep('1 ', k)}`, left: k => `left:${rep('1', k)}x`, color: k => `color:rgb(1 2 3 / ${rep('1', k)})`,
      fontSize: k => `font-size:${rep('1', k)}x`, font: k => `font:${rep('a ', k)}`, background: k => `background:${rep('a ', k)}`,
      backgroundUrl: k => `background:${rep('url(', k)}`, transform: k => `transform:${rep('translate(1', k)}`, clip: k => `clip:rect(${rep('1 ', k)})`,
      display: k => `display:${rep('a', k)}`, opacity: k => `opacity:${rep('1', k)}`, filter: k => `filter:${rep('opacity(', k)}`,
      clipPath: k => `clip-path:inset(${rep('1', k)}`, textIndent: k => `text-indent:${rep('1', k)}x`,
    }
    for (const [what, value] of Object.entries(values)) {
      const shapes = {
        // Just under the cap, so each is read: once, when the sheet is read.
        star: fill(`<style>*{${value(near)}}</style>`, '<b>x'),
        cls: fill(`<style>.a{${value(near)}}</style>`, '<i class=a>x'),
        tag: fill(`<style>b{${value(near)}}</style>`, '<b>x'),
        // Over the cap: unreadable, at once.
        over: fill(`<style>*{${value(2 * MAX_SHEET_DECL_CHARS)}}</style>`, '<b>x'),
      }
      for (const [how, html] of Object.entries(shapes)) {
        const t0 = performance.now()
        const out = visibleText(html)
        expect(performance.now() - t0, `${what} ${how}`).toBeLessThan(budget(1_000))
        if (how === 'over') expect(out, `${what} ${how}`).toBe('')
      }
    }
    // Many declarations in one rule, and many rules matching every element.
    for (const [what, html] of Object.entries({
      manyDecls: fill(`<style>*{${'color:#000;'.repeat(9_000)}}</style>`, '<b>x'),
      manyStarRules: fill(`<style>${'*{color:#000}'.repeat(7_000)}</style>`, '<b>x'),
      manyClassRules: fill(`<style>${'.a{color:#000}'.repeat(4_000)}</style>`, '<b class=a>x'),
    })) {
      const t0 = performance.now()
      visibleText(html)
      expect(performance.now() - t0, what).toBeLessThan(budget(1_000))
    }
    // A long value that is no reason to stop reading, just under the cap, still applies.
    expect(visibleText(`<style>.h{display:none;margin:${rep('1 ', near - 20)}}</style><p>Hello there</p><p class="h">INJECT</p>`)).toBe('Hello there')
    expect(visibleText(`<style>.k{font-family:${rep('a,', near - 20)}a}</style><p class="k">Hello there</p>`)).toBe('Hello there')
  })

  it('hiding rules matched by their subject cost under a second: many rules, many elements, long selectors (review 6b round 8)', () => {
    const shapes: Record<string, string> = {
      manySubjects: fill(`<style>${Array.from({ length: 3_000 }, (_, k) => `.a${k} .b${k % 50}{display:none}`).join('')}</style>`, '<i class="b1 b2 b3">x</i>'),
      sameSubject: fill(`<style>${'.a .b{display:none}'.repeat(4_000)}</style>`, '<i class=b>x</i>'),
      condSubjects: fill(`<style>@media (max-width:600px){${Array.from({ length: 3_000 }, (_, k) => `.a .c${k}{display:none}`).join('')}}</style>`, `<i class="${Array.from({ length: 40 }, (_, k) => `c${k}`).join(' ')}">x</i>`),
      starSubject: fill(`<style>${'.a *{display:none}'.repeat(4_000)}</style>`, '<i>x</i>'),
      longSelector: fill(`<style>${'.a '.repeat(30_000)}.b{display:none}</style>`, '<i class=b>x</i><p>y</p>'),
      longCombinators: fill(`<style>${'.a>'.repeat(30_000)}.b{display:none}</style>`, '<i class=b>x</i><p>y</p>'),
      longBrackets: fill(`<style>.a ${'[a="'.repeat(20_000)}{display:none}</style>`, '<p>y</p>'),
      longParens: fill(`<style>.c${':is('.repeat(20_000)} .b{display:none}</style>`, '<p>y</p>'),
      manyCommas: fill(`<style>${Array.from({ length: 3_900 }, (_, k) => `.a .b${k}`).join(',')}{display:none}</style>`, '<i class=b7>x</i>'),
    }
    for (const [what, html] of Object.entries(shapes)) {
      const t0 = performance.now()
      messageText({ html })
      expect(performance.now() - t0, what).toBeLessThan(budget(1_000))
    }
  })

  it('every hostile shape costs under a second', () => {
    const half = (a: string, b: string) => a.repeat(Math.floor(K / 2 / a.length)) + b.repeat(Math.floor(K / 2 / b.length))
    const shapes: Record<string, string> = {
      divs: '<div>'.repeat(K / 5), endP: half('<div>', '</p>'), anchors: fill('', '<a><div>'), tables: '<table>'.repeat(K / 7), selects: fill('', '<select><option>'),
      formattingAttrs: fill('', '<b a=1><i a=2><u a=3><s a=4>x'), styles: fill('', '<span style="font-size:0;color:transparent;visibility:hidden">x</span>'),
      longStyle: `<div style="${'a:b;'.repeat(K / 4)}">x</div>`, cssComments: `<div style="${'/*'.repeat(K / 2)}">x</div>`, cssEscapes: `<div style="${'\\61'.repeat(K / 3)}">x</div>`,
      text: 'word '.repeat(K / 5), entities: '&amp;'.repeat(K / 5), fdfa: `<p>${'ﷺ'.repeat(K)}</p>`, noscripts: fill('', '<noscript><b></noscript>'),
    }
    for (const [what, html] of Object.entries(shapes)) {
      const t0 = performance.now()
      messageText({ html })
      expect(performance.now() - t0, what).toBeLessThan(budget(1_000))
    }
  })
})
