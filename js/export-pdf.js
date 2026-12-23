/* PDF export: lays the document out off screen, finds page breaks that don't cut
   through a line, image or table row, then captures it a few pages at a time.
   Capturing in small bands keeps long documents under browser canvas size limits. */
(function () {
    'use strict';

    const PAGE_W = 595.28; // A4 in points
    const PAGE_H = 841.89;
    const MARGIN = 36;
    const LAYOUT_W = 720; // CSS pixels, matches .export-page
    const PT_PER_PX = (PAGE_W - 2 * MARGIN) / LAYOUT_W;
    const PAGE_PX = Math.floor((PAGE_H - 2 * MARGIN) / PT_PER_PX);
    const SCALE = 2;
    const PAGES_PER_BAND = 4;

    /* Vertical extents, relative to the page element, that must stay on one page. */
    function unbreakableBoxes(root) {
        const top = root.getBoundingClientRect().top;
        const boxes = [];
        const add = (rect) => {
            if (rect.height > 0) boxes.push({ top: rect.top - top, bottom: rect.bottom - top });
        };
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        while (walker.nextNode()) {
            if (!walker.currentNode.data.trim()) continue;
            range.selectNodeContents(walker.currentNode);
            [...range.getClientRects()].forEach(add);
        }
        root.querySelectorAll('img, svg, tr, input').forEach((el) => add(el.getBoundingClientRect()));

        // Keep a heading together with the first line of whatever follows it.
        root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
            const next = h.nextElementSibling;
            const rect = h.getBoundingClientRect();
            const bottom = next ? next.getBoundingClientRect().top + 30 : rect.bottom;
            boxes.push({ top: rect.top - top, bottom: Math.max(rect.bottom, bottom) - top });
        });
        // Boxes taller than a page have to be split somewhere.
        return boxes.filter((b) => b.bottom - b.top < PAGE_PX);
    }

    function findPages(root) {
        const total = Math.ceil(root.getBoundingClientRect().height);
        const boxes = unbreakableBoxes(root);
        const pages = [];
        let start = 0;
        while (start < total) {
            let end = Math.min(start + PAGE_PX, total);
            if (end < total) {
                let cut = end;
                let moved = true;
                while (moved) {
                    moved = false;
                    for (const b of boxes) {
                        if (b.top < cut && b.bottom > cut) {
                            cut = Math.floor(b.top);
                            moved = true;
                        }
                    }
                }
                if (cut > start) end = cut;
            }
            pages.push({ start, end });
            start = end;
        }
        return pages;
    }

    function linksIn(root) {
        const box = root.getBoundingClientRect();
        const links = [];
        root.querySelectorAll('a[href]').forEach((a) => {
            const href = a.getAttribute('href');
            if (!/^(https?:|mailto:)/i.test(href)) return;
            [...a.getClientRects()].forEach((r) => links.push({
                href, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height
            }));
        });
        return links;
    }

    async function addDocument(pdf, element, state, onPage) {
        const host = document.createElement('div');
        host.className = 'export-host';
        host.appendChild(element);
        document.body.appendChild(host);
        try {
            const pages = findPages(element);
            const links = linksIn(element);
            for (let i = 0; i < pages.length; i += PAGES_PER_BAND) {
                const group = pages.slice(i, i + PAGES_PER_BAND);
                const bandTop = group[0].start;
                const band = await html2canvas(element, {
                    scale: SCALE,
                    y: bandTop,
                    height: group[group.length - 1].end - bandTop,
                    backgroundColor: '#ffffff',
                    logging: false,
                    ignoreElements: (el) => el.classList.contains('container')
                });
                group.forEach((page, n) => {
                    const height = page.end - page.start;
                    const slice = document.createElement('canvas');
                    slice.width = band.width;
                    slice.height = Math.max(1, Math.round(height * SCALE));
                    const ctx = slice.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, slice.width, slice.height);
                    ctx.drawImage(band, 0, -Math.round((page.start - bandTop) * SCALE));

                    if (state.started) pdf.addPage();
                    state.started = true;
                    pdf.addImage(slice.toDataURL('image/jpeg', 0.95), 'JPEG', MARGIN, MARGIN,
                        LAYOUT_W * PT_PER_PX, height * PT_PER_PX);
                    links.filter((l) => l.y >= page.start && l.y < page.end).forEach((l) => {
                        pdf.link(MARGIN + l.x * PT_PER_PX, MARGIN + (l.y - page.start) * PT_PER_PX,
                            l.w * PT_PER_PX, l.h * PT_PER_PX, { url: l.href });
                    });
                    onPage(i + n + 1, pages.length);
                });
                // Let the progress bar repaint.
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        } finally {
            host.remove();
        }
    }

    /* documents: [{ name, element }]. Each one starts on a new page. */
    async function createPdf(documents, title, onProgress) {
        const pdf = new jspdf.jsPDF({ unit: 'pt', format: 'a4', compress: true });
        pdf.setProperties({ title });
        const state = { started: false };
        for (let i = 0; i < documents.length; i++) {
            const doc = documents[i];
            await addDocument(pdf, doc.element, state, (page, pages) => {
                onProgress((i + page / pages) / documents.length,
                    `${doc.name}, page ${page} of ${pages}`);
            });
        }
        return pdf.output('blob');
    }

    window.createPdf = createPdf;
})();
