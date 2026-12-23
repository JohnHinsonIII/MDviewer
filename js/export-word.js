/* Word export: converts rendered HTML into a real .docx with native headings,
   lists, tables and links, so the result can be edited in Word. */
(function () {
    'use strict';

    const MAX_IMAGE_W = 620; // pixels between the margins of a Letter page
    const MAX_IMAGE_H = 800;
    const TEXT_W = 9360; // twips between the margins
    const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE',
        'BLOCKQUOTE', 'TABLE', 'HR', 'DIV', 'SECTION', 'ARTICLE', 'DETAILS', 'SUMMARY',
        'CENTER', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'HEADER', 'FOOTER', 'MAIN',
        'ASIDE', 'NAV', 'ADDRESS']);

    // Control characters are not allowed in XML and make Word reject the file.
    const clean = (text) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');

    function alignment(el) {
        const value = (el.style && el.style.textAlign) || el.getAttribute('align');
        return { center: docx.AlignmentType.CENTER, right: docx.AlignmentType.RIGHT }[value];
    }

    function codeLines(text, font) {
        return text.split('\n').map((line, i) => new docx.TextRun({
            text: line, break: i ? 1 : undefined, ...font
        }));
    }

    function imageRun(img) {
        const natural = { w: img.naturalWidth || 1, h: img.naturalHeight || 1 };
        const attrW = parseInt(img.getAttribute('width'), 10);
        const attrH = parseInt(img.getAttribute('height'), 10);
        let w = attrW || (attrH ? attrH * natural.w / natural.h : natural.w);
        let h = attrW && attrH ? attrH : w * natural.h / natural.w;
        const fit = Math.min(1, MAX_IMAGE_W / w, MAX_IMAGE_H / h);
        w = Math.max(1, Math.round(w * fit));
        h = Math.max(1, Math.round(h * fit));
        const binary = atob(img.src.split(',')[1]);
        const data = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        const alt = clean(img.alt || '');
        return new docx.ImageRun({
            type: 'png', data, transformation: { width: w, height: h },
            altText: { name: alt || 'Image', title: alt, description: alt }
        });
    }

    function inline(node, style) {
        if (node.nodeType === Node.TEXT_NODE) {
            const text = clean(node.data).replace(/\s+/g, ' ');
            return text ? [new docx.TextRun({ text, ...style })] : [];
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return [];
        const next = { ...style };
        switch (node.tagName) {
            case 'BR': return [new docx.TextRun({ break: 1 })];
            case 'IMG': return [imageRun(node)];
            case 'INPUT':
                return node.type === 'checkbox'
                    ? [new docx.TextRun({ text: node.checked ? '☑ ' : '☐ ', ...style })] : [];
            case 'STRONG': case 'B': next.bold = true; break;
            case 'EM': case 'I': next.italics = true; break;
            case 'DEL': case 'S': next.strike = true; break;
            case 'U': case 'INS': next.underline = {}; break;
            case 'SUB': next.subScript = true; break;
            case 'SUP': next.superScript = true; break;
            case 'CODE': case 'KBD':
                next.font = 'Consolas';
                next.shading = { type: docx.ShadingType.CLEAR, fill: 'F1F5F9' };
                break;
            case 'A': {
                const href = node.getAttribute('href') || '';
                if (/^(https?:|mailto:)/i.test(href)) {
                    return [new docx.ExternalHyperlink({
                        link: node.href,
                        children: children(node, { ...style, color: '2563EB', underline: {} })
                    })];
                }
            }
        }
        return children(node, next);
    }

    function children(node, style) {
        return [...node.childNodes].flatMap((child) => inline(child, style));
    }

    class Converter {
        constructor() {
            this.numbering = [];
        }

        paragraph(runs, ctx, extra) {
            return new docx.Paragraph({
                children: runs,
                spacing: { after: ctx.tight ? 60 : 160 },
                indent: ctx.indent ? { left: ctx.indent } : undefined,
                border: ctx.quote
                    ? { left: { style: docx.BorderStyle.SINGLE, size: 18, color: '3B82F6', space: 10 } }
                    : undefined,
                alignment: ctx.align,
                ...extra
            });
        }

        /* Convert an element's contents, grouping loose inline nodes into paragraphs. */
        flow(parent, ctx) {
            const out = [];
            let loose = [];
            let marker = ctx.marker; // list bullet, used by the first paragraph only
            const inner = { ...ctx, marker: undefined };
            const take = () => {
                const extra = marker ? { numbering: marker, indent: undefined } : {};
                marker = undefined;
                return extra;
            };
            const flush = () => {
                const runs = loose.flatMap((n) => inline(n, ctx.style || {}));
                const hasContent = loose.some((n) => n.nodeType === Node.ELEMENT_NODE
                    || (n.nodeType === Node.TEXT_NODE && n.data.trim()));
                loose = [];
                if (runs.length && hasContent) out.push(this.paragraph(runs, inner, take()));
            };
            for (const node of parent.childNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE || !BLOCKS.has(node.tagName)) {
                    loose.push(node);
                    continue;
                }
                flush();
                if (marker && node.tagName !== 'P') {
                    // A list item that opens with a table, code block or nested list.
                    out.push(this.paragraph([], inner, take()));
                }
                out.push(...this.block(node, inner, take));
            }
            flush();
            if (marker) out.push(this.paragraph([], inner, take()));
            return out;
        }

        block(el, ctx, take) {
            const align = alignment(el) || ctx.align;
            switch (el.tagName) {
                case 'P':
                    return [this.paragraph(children(el, ctx.style || {}), { ...ctx, align }, take())];
                case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
                    return [this.paragraph(children(el, ctx.style || {}), { ...ctx, align }, {
                        heading: docx.HeadingLevel['HEADING_' + el.tagName[1]],
                        spacing: { before: 280, after: 120 },
                        keepNext: true
                    })];
                case 'UL': case 'OL': return this.list(el, ctx);
                case 'BLOCKQUOTE':
                    return this.flow(el, {
                        ...ctx, quote: true, indent: (ctx.indent || 0) + 360,
                        style: { ...ctx.style, italics: true }
                    });
                case 'PRE':
                    return [this.paragraph(
                        codeLines(clean(el.textContent.replace(/\n$/, '')), { font: 'Consolas', size: 19 }),
                        ctx,
                        { shading: { type: docx.ShadingType.CLEAR, fill: 'F1F5F9' }, alignment: docx.AlignmentType.LEFT }
                    )];
                case 'HR':
                    return [this.paragraph([], ctx, {
                        border: { bottom: { style: docx.BorderStyle.SINGLE, size: 6, color: 'CBD5E1' } }
                    })];
                case 'TABLE': return this.table(el, ctx);
                case 'SUMMARY': case 'DT':
                    return this.flow(el, { ...ctx, style: { ...ctx.style, bold: true } });
                case 'DD': return this.flow(el, { ...ctx, indent: (ctx.indent || 0) + 480 });
                case 'CENTER': return this.flow(el, { ...ctx, align: docx.AlignmentType.CENTER });
                default: return this.flow(el, { ...ctx, align });
            }
        }

        list(el, ctx) {
            const ordered = el.tagName === 'OL';
            const left = (ctx.indent || 0) + 480;
            const reference = 'list-' + this.numbering.length;
            const depth = ctx.depth || 0;
            // Each list gets its own definition, so numbering restarts and "start" is kept.
            this.numbering.push({
                reference,
                levels: [{
                    level: 0,
                    format: ordered ? docx.LevelFormat.DECIMAL : docx.LevelFormat.BULLET,
                    text: ordered ? '%1.' : ['•', '◦', '▪'][depth % 3],
                    start: ordered ? (el.start >= 0 ? el.start : 1) : 1,
                    alignment: docx.AlignmentType.LEFT,
                    style: { paragraph: { indent: { left, hanging: 300 } } }
                }]
            });
            return [...el.children].flatMap((li) => {
                const task = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
                return this.flow(li, {
                    ...ctx, indent: left, depth: depth + 1, tight: true,
                    marker: task ? undefined : { reference, level: 0 }
                });
            });
        }

        table(el, ctx) {
            const rows = [...el.rows].filter((row) => row.cells.length);
            if (!rows.length) return [];
            const columns = Math.max(...rows.map((r) => [...r.cells].reduce((n, c) => n + c.colSpan, 0)));
            const available = Math.max(2000, TEXT_W - (ctx.indent || 0));
            const width = Math.floor(available / columns);
            const line = { style: docx.BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
            const table = new docx.Table({
                width: { size: width * columns, type: docx.WidthType.DXA },
                columnWidths: Array(columns).fill(width),
                indent: ctx.indent ? { size: ctx.indent, type: docx.WidthType.DXA } : undefined,
                rows: rows.map((row) => new docx.TableRow({
                    cantSplit: true,
                    tableHeader: row.parentNode.tagName === 'THEAD',
                    children: [...row.cells].map((cell) => {
                        const head = cell.tagName === 'TH';
                        const content = this.flow(cell, {
                            tight: true, align: alignment(cell),
                            style: head ? { bold: true } : {}
                        });
                        // Word requires every cell to end with a paragraph.
                        if (!(content[content.length - 1] instanceof docx.Paragraph)) {
                            content.push(new docx.Paragraph({}));
                        }
                        return new docx.TableCell({
                            children: content,
                            columnSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
                            rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
                            width: { size: width * cell.colSpan, type: docx.WidthType.DXA },
                            borders: { top: line, bottom: line, left: line, right: line },
                            margins: { top: 60, bottom: 60, left: 120, right: 120 },
                            shading: head ? { type: docx.ShadingType.CLEAR, fill: 'E2E8F0' } : undefined
                        });
                    })
                }))
            });
            return [table, new docx.Paragraph({ spacing: { after: 100 } })];
        }
    }

    /* documents: [{ name, element }]. Each one starts on a new page. */
    async function createWord(documents, title, onProgress) {
        const converter = new Converter();
        const sections = documents.map((doc, i) => {
            onProgress(0.8 * (i + 1) / documents.length, doc.name);
            const children = converter.flow(doc.element, {});
            return {
                properties: {
                    type: docx.SectionType.NEXT_PAGE,
                    page: {
                        size: { width: 12240, height: 15840 },
                        margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
                    }
                },
                children: children.length ? children : [new docx.Paragraph({})]
            };
        });
        const heading = (size) => ({ run: { size, bold: true, color: '1F2937', font: 'Calibri' } });
        return docx.Packer.toBlob(new docx.Document({
            title: clean(title),
            creator: 'Markdown Pro',
            numbering: { config: converter.numbering },
            styles: {
                default: {
                    document: { run: { font: 'Calibri', size: 22 } },
                    heading1: heading(36), heading2: heading(30), heading3: heading(26),
                    heading4: heading(24), heading5: heading(22), heading6: heading(22)
                }
            },
            sections
        }));
    }

    window.createWord = createWord;
})();
