/* Markdown to safe HTML, shared by the preview and both exporters. */
(function () {
    'use strict';

    // Dropped files can come from anywhere, so their HTML is sanitized before display.
    const PURIFY = {
        FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'dialog'],
        ADD_ATTR: ['target']
    };

    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
        if (node.tagName === 'A' && /^https?:/i.test(node.getAttribute('href') || '')) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener noreferrer');
        }
    });

    function renderInto(element, markdown) {
        const html = marked.parse(markdown, { breaks: true, gfm: true });
        element.innerHTML = DOMPurify.sanitize(html, PURIFY);
        Prism.highlightAllUnder(element);
    }

    function loadImage(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Image could not be decoded'));
            img.src = src;
        });
    }

    /* Re-encode as PNG so PDF and Word can both use any format the browser can read. */
    async function toPng(src) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let url;
        try {
            const response = await fetch(src, { signal: controller.signal });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            url = URL.createObjectURL(await response.blob());
            const img = await loadImage(url);
            const width = img.naturalWidth || 300;
            const height = img.naturalHeight || 150;
            const scale = Math.min(1, 1600 / Math.max(width, height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(height * scale));
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            return { data: canvas.toDataURL('image/png'), width, height };
        } finally {
            clearTimeout(timer);
            if (url) URL.revokeObjectURL(url);
        }
    }

    /* Build a detached copy of a document for export. Images that can't be read
       (offline, blocked by the site, or relative to a folder we never saw) become text. */
    async function renderForExport(markdown) {
        const element = document.createElement('div');
        element.className = 'markdown-preview export-page';
        // Parse in an inert document so original image URLs are not fetched twice.
        const inert = document.implementation.createHTMLDocument('');
        const holder = inert.createElement('div');
        renderInto(holder, markdown);

        let missingImages = 0;
        await Promise.all([...holder.querySelectorAll('img')].map(async (img) => {
            try {
                const png = await toPng(img.getAttribute('src'));
                if (!img.hasAttribute('width') && !img.hasAttribute('height')) {
                    img.setAttribute('width', png.width);
                }
                img.setAttribute('src', png.data);
                img.removeAttribute('srcset');
            } catch (error) {
                missingImages++;
                const label = img.getAttribute('alt') || img.getAttribute('src') || 'no description';
                img.replaceWith(inert.createTextNode('[Image: ' + label + ']'));
            }
        }));

        holder.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
        element.append(...[...holder.childNodes].map((n) => document.importNode(n, true)));
        await Promise.all([...element.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
        return { element, missingImages };
    }

    window.MarkdownRenderer = { renderInto, renderForExport };
})();
