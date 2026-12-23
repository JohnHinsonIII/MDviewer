(function () {
    'use strict';

    const FILE_TYPES = /\.(md|markdown|txt)$/i;
    const SESSION_TYPE = /\.json$/i;
    /* The ?v= this script was loaded with, so files it loads later are from the same release. */
    const RELEASE = new URL(document.currentScript.src).search;
    const EXPORT_LIBS = {
        pdf: ['vendor/html2canvas.min.js', 'vendor/jspdf.umd.min.js', 'js/export-pdf.js' + RELEASE],
        word: ['vendor/docx.iife.js', 'js/export-word.js' + RELEASE],
        zip: ['vendor/fflate.umd.js']
    };
    const VIEWS = ['library', 'editor', 'preview'];
    const $ = (id) => document.getElementById(id);
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    const scripts = new Map();
    function loadScript(src) {
        if (!scripts.has(src)) {
            scripts.set(src, new Promise((resolve, reject) => {
                const el = document.createElement('script');
                el.src = src;
                el.onload = resolve;
                el.onerror = () => {
                    scripts.delete(src);
                    el.remove();
                    reject(new Error('could not load ' + src));
                };
                document.head.appendChild(el);
            }));
        }
        return scripts.get(src);
    }

    async function loadLibs(kind) {
        for (const src of EXPORT_LIBS[kind]) await loadScript(src);
    }

    function safeFileName(name) {
        return name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120)
            || 'document';
    }

    function download(blob, name) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }

    class MarkdownViewer {
        constructor() {
            this.store = new DocumentStore();
            this.docs = [];
            this.currentId = null;
            this.ticked = new Set();
            this.dirty = new Set();
            this.saveTimer = null;
            this.statusTimer = null;
            this.busy = false;
            this.channel = 'BroadcastChannel' in window ? new BroadcastChannel('mdviewer') : null;

            this.editor = $('markdownEditor');
            this.preview = $('markdownPreview');
            this.nameInput = $('docName');
            this.dropZone = $('dropZone');
            this.list = $('docList');
            this.search = $('docSearch');
            this.collapsed = new Set();
            this.exportButtons = [$('exportPdf'), $('exportWord'), $('exportAll')];
        }

        async init() {
            this.setupEvents();
            this.setupDragAndDrop();
            this.restoreViews();
            await this.store.init();
            this.docs = await this.store.all();
            let last = null;
            try { last = localStorage.getItem('mdviewer.current'); } catch (e) { /* blocked */ }
            this.select(this.find(last) ? last : this.docs[0] && this.docs[0].id);
            if (!this.store.persistent) {
                this.showStatus('This browser is blocking storage, so documents will be lost when you close the page.', 'error');
            }
        }

        get current() { return this.find(this.currentId); }

        find(id) { return this.docs.find((d) => d.id === id); }

        /* ---------- Create, read, update, delete ---------- */

        uniqueName(name, exceptId) {
            const taken = new Set(this.docs.filter((d) => d.id !== exceptId).map((d) => d.name.toLowerCase()));
            let candidate = name;
            for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name} (${n})`;
            return candidate;
        }

        newId() {
            return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        }

        add(name, content) {
            const now = Date.now();
            const doc = {
                id: this.newId(),
                name: this.uniqueName(name),
                content,
                order: this.docs.reduce((max, d) => Math.max(max, d.order), 0) + 1,
                created: now,
                updated: now
            };
            this.docs.push(doc);
            this.markDirty(doc);
            return doc;
        }

        createDocument() {
            const doc = this.add('Untitled', '');
            this.search.value = '';
            this.select(doc.id);
            this.focusName();
        }

        focusName() {
            this.setCollapsed('editor', false);
            this.nameInput.focus();
            this.nameInput.select();
        }

        select(id) {
            this.currentId = id || null;
            try { localStorage.setItem('mdviewer.current', this.currentId || ''); } catch (e) { /* blocked */ }
            this.showCurrent();
            this.renderList();
        }

        showCurrent() {
            const doc = this.current;
            this.dropZone.hidden = !!doc;
            this.editor.hidden = !doc;
            this.nameInput.hidden = !doc;
            $('noDocTitle').hidden = !!doc;
            this.editor.value = doc ? doc.content : '';
            this.nameInput.value = doc ? doc.name : '';
            this.updatePreview();
            this.updateWordCount();
        }

        rename(value) {
            const doc = this.current;
            if (!doc) return;
            const name = value.trim();
            if (name && name !== doc.name) {
                doc.name = this.uniqueName(name, doc.id);
                doc.updated = Date.now();
                this.markDirty(doc);
            }
            this.nameInput.value = doc.name;
            this.renderList();
        }

        async remove(ids) {
            const removed = this.docs.filter((d) => ids.includes(d.id));
            if (!removed.length) return;
            const wasTicked = removed.filter((d) => this.ticked.has(d.id)).map((d) => d.id);
            const index = this.docs.findIndex((d) => d.id === this.currentId);
            this.docs = this.docs.filter((d) => !ids.includes(d.id));
            ids.forEach((id) => { this.ticked.delete(id); this.dirty.delete(id); });
            if (ids.includes(this.currentId)) {
                const next = this.docs[Math.min(index, this.docs.length - 1)];
                this.select(next && next.id);
            } else {
                this.renderList();
            }
            await this.persist(() => this.store.remove(ids));
            const what = removed.length === 1 ? `“${removed[0].name}”` : plural(removed.length, 'document');
            this.showStatus(`Deleted ${what}`, 'info', {
                label: 'Undo',
                run: () => {
                    this.docs = this.docs.concat(removed).sort((a, b) => a.order - b.order);
                    removed.forEach((d) => this.markDirty(d));
                    wasTicked.forEach((id) => this.ticked.add(id));
                    this.select(removed[0].id);
                    this.showStatus(`Restored ${what}`, 'success');
                }
            });
        }

        move(id, step) {
            const from = this.docs.findIndex((d) => d.id === id);
            const to = from + step;
            if (to < 0 || to >= this.docs.length) return;
            [this.docs[from], this.docs[to]] = [this.docs[to], this.docs[from]];
            this.docs.forEach((d, i) => {
                if (d.order !== i + 1) {
                    d.order = i + 1;
                    this.markDirty(d);
                }
            });
            this.renderList();
        }

        /* ---------- Saving ---------- */

        markDirty(doc) {
            this.dirty.add(doc.id);
            $('saveState').textContent = 'Saving…';
            clearTimeout(this.saveTimer);
            this.saveTimer = setTimeout(() => this.flush(), 300);
        }

        async flush() {
            clearTimeout(this.saveTimer);
            const ids = [...this.dirty];
            if (!ids.length) return;
            this.dirty.clear();
            const saved = await this.persist(() => this.store.save(ids.map((id) => this.find(id)).filter(Boolean)));
            if (!saved) ids.filter((id) => this.find(id)).forEach((id) => this.dirty.add(id));
        }

        async persist(write) {
            try {
                await write();
                $('saveState').textContent = this.store.persistent ? 'Saved in this browser' : 'Not saved';
                if (this.channel) this.channel.postMessage('changed');
                return true;
            } catch (error) {
                console.error('Save failed:', error);
                $('saveState').textContent = 'Not saved';
                this.showStatus('Could not save: ' + (error && error.message || 'storage error'), 'error');
                return false;
            }
        }

        /* Another tab changed something. Unsaved local edits win over what it wrote. */
        async reload() {
            const stored = await this.store.all();
            const local = this.docs.filter((d) => this.dirty.has(d.id));
            const localIds = new Set(local.map((d) => d.id));
            const before = this.current;
            this.docs = stored.filter((d) => !localIds.has(d.id)).concat(local)
                .sort((a, b) => a.order - b.order);
            [...this.ticked].forEach((id) => { if (!this.find(id)) this.ticked.delete(id); });
            const now = this.current;
            if (!now) {
                this.select(this.docs[0] && this.docs[0].id);
            } else {
                if (!before || before.content !== now.content || before.name !== now.name) this.showCurrent();
                this.renderList();
            }
        }

        /* ---------- Opening files ---------- */

        pickFiles(accept) {
            $('fileInput').accept = accept;
            $('fileInput').click();
        }

        async importFiles(fileList) {
            const sessions = [...fileList].filter((f) => SESSION_TYPE.test(f.name));
            const all = [...fileList].filter((f) => !SESSION_TYPE.test(f.name));
            const badSessions = [];
            for (const file of sessions) {
                if (!await this.openSession(file)) badSessions.push(file.name);
            }
            const files = all.filter((f) => FILE_TYPES.test(f.name))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            const skipped = all.length - files.length;
            if (!files.length) {
                if (skipped) this.showStatus('Only .md, .markdown, .txt and session .json files can be opened.', 'error');
                return;
            }
            const added = [];
            const failed = [];
            for (let i = 0; i < files.length; i++) {
                this.showProgress(`Opening ${files[i].name} (${i + 1} of ${files.length})`, i / files.length);
                try {
                    added.push(this.add(files[i].name.replace(FILE_TYPES, ''), await files[i].text()));
                } catch (error) {
                    console.error('Could not read', files[i].name, error);
                    failed.push(files[i].name);
                }
            }
            if (added.length) {
                this.search.value = '';
                if (added.length > 1) {
                    // Files opened together are ready to export together.
                    this.ticked = new Set(added.map((d) => d.id));
                    $('combine').checked = true;
                }
                this.select(added[0].id);
            }
            const notes = [];
            if (skipped) notes.push(`${plural(skipped, 'file')} skipped (not Markdown)`);
            failed.push(...badSessions);
            if (failed.length) notes.push(`could not read ${failed.join(', ')}`);
            this.showStatus([`Opened ${plural(added.length, 'file')}`, ...notes].join('. '),
                failed.length ? 'error' : 'success');
        }

        /* ---------- Sessions ---------- */

        /* `synced` is the version of a document that a session file last held. It tells
           openSession whether this browser has changes that no session file has. */
        saveSession() {
            if (!this.docs.length) {
                this.showStatus('There is nothing to save yet. Open or create a document first.', 'error');
                return;
            }
            const text = SessionFile.build({
                docs: this.docs,
                current: this.currentId,
                ticked: [...this.ticked],
                combine: $('combine').checked,
                combinedName: $('combinedName').value
            });
            const now = new Date();
            const two = (n) => String(n).padStart(2, '0');
            const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
            const name = `MDviewer session ${stamp}.json`;
            download(new Blob([text], { type: 'application/json' }), name);
            this.docs.forEach((d) => {
                d.synced = d.updated;
                this.markDirty(d);
            });
            this.showStatus(`Saved ${plural(this.docs.length, 'document')} to “${name}”. In your other browser, choose Open session and pick this file.`, 'success');
        }

        async openSession(file) {
            let session;
            try {
                session = SessionFile.parse(await file.text());
            } catch (error) {
                console.error('Could not open session', file.name, error);
                this.showStatus(`Could not open ${file.name}: ${error.message}.`, 'error');
                return false;
            }
            if (!session.docs.length) {
                this.showStatus('That session has no documents in it.', 'error');
                return false;
            }

            const before = {
                docs: new Map(this.docs.map((d) => [d.id, { ...d }])),
                current: this.currentId,
                ticked: this.ticked,
                combine: $('combine').checked,
                combinedName: $('combinedName').value
            };
            const { arranged, counts } = this.mergeSession(session.docs);
            arranged.forEach((d, i) => { d.order = i + 1; });
            this.docs = arranged;
            this.docs.forEach((d) => this.markDirty(d));
            const applied = new Map(this.docs.map((d) => [d.id, d.updated]));

            this.search.value = '';
            this.ticked = new Set(session.ticked.filter((id) => this.find(id)));
            $('combine').checked = session.combine;
            $('combinedName').value = session.combinedName || 'Combined documents';
            this.select(this.find(session.current) ? session.current : session.docs[0].id);

            const notes = [];
            if (counts.added) notes.push(`${counts.added} added`);
            if (counts.updated) notes.push(`${counts.updated} updated`);
            if (counts.kept) notes.push(`${counts.kept} already up to date here`);
            if (counts.both) notes.push(`${counts.both} changed in both places, so both versions were kept`);
            this.showStatus(`Opened session: ${notes.join(', ')}.`, 'success', {
                label: 'Undo',
                run: () => this.undoOpenSession(before, applied)
            });
            return true;
        }

        /* Session documents come first, in the session's order. Nothing here is ever dropped. */
        mergeSession(incoming) {
            const counts = { added: 0, updated: 0, kept: 0, both: 0 };
            const arranged = [];
            const insert = (doc) => {
                doc.name = this.uniqueName(doc.name, doc.id);
                doc.synced = doc.updated;
                this.docs.push(doc);
                arranged.push(doc);
            };
            for (const theirs of incoming) {
                const ours = this.find(theirs.id);
                if (!ours) {
                    insert(theirs);
                    counts.added++;
                    continue;
                }
                arranged.push(ours);
                const seen = ours.synced || 0;
                if (ours.name === theirs.name && ours.content === theirs.content) {
                    ours.updated = ours.synced = Math.max(ours.updated, theirs.updated);
                    counts.kept++;
                } else if (theirs.updated <= seen) {
                    counts.kept++; // ours was made from this version or a later one
                } else if (ours.updated === seen) {
                    ours.name = this.uniqueName(theirs.name, ours.id);
                    ours.content = theirs.content;
                    ours.updated = ours.synced = theirs.updated;
                    counts.updated++;
                } else {
                    ours.synced = theirs.updated; // so opening this file again adds no second copy
                    insert({ ...theirs, id: this.newId(), name: `${theirs.name.slice(0, 100)} (from session)` });
                    counts.both++;
                }
            }
            const placed = new Set(arranged);
            return { arranged: arranged.concat(this.docs.filter((d) => !placed.has(d))), counts };
        }

        /* Documents edited or created after the session was opened stay as they are. */
        async undoOpenSession(before, applied) {
            const untouched = (d) => applied.get(d.id) === d.updated;
            const removed = this.docs.filter((d) => !before.docs.has(d.id) && untouched(d)).map((d) => d.id);
            this.docs = this.docs.filter((d) => !removed.includes(d.id))
                .map((d) => (before.docs.has(d.id) && untouched(d) ? before.docs.get(d.id) : d))
                .sort((a, b) => a.order - b.order);
            this.docs.forEach((d) => this.markDirty(d));
            removed.forEach((id) => this.dirty.delete(id));
            this.ticked = new Set([...before.ticked].filter((id) => this.find(id)));
            $('combine').checked = before.combine;
            $('combinedName').value = before.combinedName;
            this.select(this.find(before.current) ? before.current : this.docs[0] && this.docs[0].id);
            if (await this.persist(() => this.store.remove(removed))) {
                this.showStatus('Put your documents back as they were', 'success');
            }
        }

        setupDragAndDrop() {
            let depth = 0;
            const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
            const end = () => { depth = 0; document.body.classList.remove('dragging'); };
            window.addEventListener('dragenter', (e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                depth++;
                document.body.classList.add('dragging');
            });
            window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
            window.addEventListener('dragleave', (e) => {
                if (hasFiles(e) && --depth <= 0) end();
            });
            window.addEventListener('drop', (e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                end();
                this.importFiles(e.dataTransfer.files);
            });
        }

        /* ---------- Export ---------- */

        /* Ticked documents if there are any, otherwise the open one. */
        exportTargets() {
            const ticked = this.docs.filter((d) => this.ticked.has(d.id));
            return ticked.length ? ticked : this.docs.filter((d) => d.id === this.currentId);
        }

        async export(formats) {
            const targets = this.exportTargets();
            if (this.busy || !targets.length) return;
            if (targets.every((d) => !d.content.trim())) {
                this.showStatus('There is nothing to export yet. Write something first.', 'error');
                return;
            }
            const combine = targets.length > 1 && $('combine').checked;
            const jobs = combine
                ? [{ title: $('combinedName').value.trim() || 'Combined documents', docs: targets }]
                : targets.map((d) => ({ title: d.name, docs: [d] }));
            const steps = jobs.length * formats.length;
            const files = [];
            let missingImages = 0;
            let step = 0;

            this.setBusy(true);
            try {
                this.showProgress('Getting ready to export', 0);
                for (const format of formats) await loadLibs(format);

                for (const job of jobs) {
                    for (const format of formats) {
                        const label = format === 'pdf' ? 'PDF' : 'Word';
                        const report = (fraction, detail) => this.showProgress(
                            `Creating ${label}: ${detail}`, (step + fraction) / steps);
                        const rendered = [];
                        for (const doc of job.docs) {
                            report(0, doc.name);
                            const result = await MarkdownRenderer.renderForExport(doc.content);
                            if (format === formats[0]) missingImages += result.missingImages;
                            rendered.push({ name: doc.name, element: result.element });
                        }
                        const create = format === 'pdf' ? createPdf : createWord;
                        files.push({
                            base: safeFileName(job.title),
                            ext: format === 'pdf' ? '.pdf' : '.docx',
                            blob: await create(rendered, job.title, report)
                        });
                        step++;
                    }
                }
                await this.deliver(files);
                const done = files.length > 2
                    ? `Exported ${files.length} files in one zip`
                    : `Exported ${files.map((f) => f.base + f.ext).join(' and ')}`;
                this.showStatus(missingImages
                    ? `${done}. ${plural(missingImages, 'image')} could not be loaded and ${missingImages === 1 ? 'was' : 'were'} replaced with text.`
                    : done, 'success');
            } catch (error) {
                console.error('Export failed:', error);
                this.showStatus('Export failed: ' + error.message, 'error');
            } finally {
                this.setBusy(false);
            }
        }

        /* Browsers may block a burst of downloads, so three or more files go in a zip. */
        async deliver(files) {
            if (files.length <= 2) {
                files.forEach((f) => download(f.blob, f.base + f.ext));
                return;
            }
            this.showProgress('Packing files', 0.99);
            await loadLibs('zip');
            const entries = {};
            const used = new Set();
            for (const f of files) {
                let name = f.base + f.ext;
                for (let n = 2; used.has(name.toLowerCase()); n++) name = `${f.base} (${n})${f.ext}`;
                used.add(name.toLowerCase());
                entries[name] = [new Uint8Array(await f.blob.arrayBuffer()), { level: 0 }];
            }
            download(new Blob([fflate.zipSync(entries)], { type: 'application/zip' }), 'markdown-export.zip');
        }

        setBusy(busy) {
            this.busy = busy;
            this.renderExportBar();
        }

        /* ---------- Rendering ---------- */

        renderExportBar() {
            const count = this.docs.filter((d) => this.ticked.has(d.id)).length;
            $('exportBar').hidden = count === 0;
            $('exportCount').textContent = count === 1 ? '1 document ticked for export' : `${count} documents ticked for export`;
            $('combineLabel').hidden = count < 2;
            $('combinedName').hidden = count < 2 || !$('combine').checked;
            this.exportButtons.forEach((b) => { b.disabled = this.busy || !this.docs.length; });
        }

        renderList() {
            const query = this.search.value.trim().toLowerCase();
            const shown = this.docs.filter((d) => !query
                || d.name.toLowerCase().includes(query) || d.content.toLowerCase().includes(query));
            const focused = document.activeElement && document.activeElement.dataset.focusKey;

            this.list.replaceChildren(...shown.map((doc) => {
                const row = $('docRow').content.firstElementChild.cloneNode(true);
                const part = (name) => row.querySelector(`[data-part="${name}"]`);
                const key = (el, name) => { el.dataset.focusKey = `${name}:${doc.id}`; };
                const position = this.docs.indexOf(doc);
                row.classList.toggle('active', doc.id === this.currentId);

                const tick = part('tick');
                tick.checked = this.ticked.has(doc.id);
                tick.setAttribute('aria-label', `Tick ${doc.name} for export`);
                key(tick, 'tick');
                tick.addEventListener('change', () => {
                    if (tick.checked) this.ticked.add(doc.id); else this.ticked.delete(doc.id);
                    this.renderExportBar();
                });

                const openBtn = part('open');
                part('name').textContent = doc.name;
                part('date').textContent = new Date(doc.updated)
                    .toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
                if (doc.id === this.currentId) openBtn.setAttribute('aria-current', 'true');
                key(openBtn, 'open');
                openBtn.addEventListener('click', () => {
                    this.select(doc.id);
                    // With only the list open there would be nowhere to see the document.
                    if (this.collapsed.has('editor') && this.collapsed.has('preview')) this.setCollapsed('editor', false);
                });

                const action = (name, label, run, disabled) => {
                    const btn = part(name);
                    btn.title = label;
                    btn.setAttribute('aria-label', `${label}: ${doc.name}`);
                    btn.disabled = !!disabled;
                    key(btn, name);
                    btn.addEventListener('click', run);
                };
                action('up', 'Move up', () => this.move(doc.id, -1), query || position === 0);
                action('down', 'Move down', () => this.move(doc.id, 1), query || position === this.docs.length - 1);
                action('rename', 'Rename', () => {
                    this.select(doc.id);
                    this.focusName();
                });
                action('delete', 'Delete', () => this.remove([doc.id]));
                return row;
            }));

            if (focused) {
                const el = [...this.list.querySelectorAll('[data-focus-key]')].find((n) => n.dataset.focusKey === focused);
                if (el) el.focus();
            }
            $('listEmpty').hidden = shown.length > 0;
            $('listEmpty').textContent = this.docs.length ? 'No documents match your search.' : 'No documents yet.';
            $('docCount').textContent = this.docs.length || '';
            this.renderExportBar();
        }

        updatePreview() {
            const doc = this.current;
            if (!doc || !doc.content.trim()) {
                const empty = document.createElement('p');
                empty.className = 'preview-empty';
                empty.textContent = doc ? 'Start typing to see the preview.' : 'Open or create a document to see it here.';
                this.preview.replaceChildren(empty);
                return;
            }
            try {
                MarkdownRenderer.renderInto(this.preview, doc.content);
            } catch (error) {
                this.preview.textContent = 'Error parsing Markdown: ' + error.message;
            }
        }

        updateWordCount() {
            const text = this.editor.value.trim();
            const words = text ? text.split(/\s+/).length : 0;
            $('wordCount').textContent = `${plural(words, 'word')} • ${plural(text.length, 'character')}`;
        }

        /* ---------- Collapsible views ---------- */

        restoreViews() {
            let saved = [];
            try { saved = (localStorage.getItem('mdviewer.collapsed') || '').split(','); } catch (e) { /* blocked */ }
            this.collapsed = new Set(VIEWS.filter((v) => saved.includes(v)));
            if (this.collapsed.size === VIEWS.length) this.collapsed.clear();
            this.renderViews();
        }

        /* One view always stays open. */
        setCollapsed(view, collapse) {
            if (collapse === this.collapsed.has(view)) return;
            if (collapse && this.collapsed.size === VIEWS.length - 1) return;
            if (collapse) this.collapsed.add(view); else this.collapsed.delete(view);
            try { localStorage.setItem('mdviewer.collapsed', [...this.collapsed].join(',')); } catch (e) { /* blocked */ }
            this.renderViews();
        }

        renderViews() {
            const lastOpen = this.collapsed.size === VIEWS.length - 1;
            VIEWS.forEach((view) => {
                const collapsed = this.collapsed.has(view);
                const panel = document.querySelector(`[data-view="${view}"]`);
                panel.classList.toggle('collapsed', collapsed);
                panel.parentElement.classList.toggle(`${view}-collapsed`, collapsed);
                panel.querySelector('[data-expand]').hidden = !collapsed;
                panel.querySelector('[data-collapse]').disabled = lastOpen && !collapsed;
            });
        }

        /* ---------- Status ---------- */

        showProgress(message, fraction) {
            clearTimeout(this.statusTimer);
            $('statusText').textContent = message;
            $('statusAction').hidden = true;
            $('statusProgress').hidden = false;
            $('statusProgress').value = fraction;
            $('statusBar').className = 'status-bar show';
        }

        showStatus(message, type = 'info', action) {
            clearTimeout(this.statusTimer);
            const button = $('statusAction');
            $('statusText').textContent = message;
            $('statusProgress').hidden = true;
            button.hidden = !action;
            button.textContent = action ? action.label : '';
            button.onclick = action ? () => action.run() : null;
            $('statusBar').className = `status-bar show ${type}`;
            this.statusTimer = setTimeout(() => $('statusBar').classList.remove('show'),
                action || type === 'error' ? 9000 : 5000);
        }

        /* ---------- Events ---------- */

        setupEvents() {
            this.editor.addEventListener('input', () => {
                const doc = this.current;
                if (!doc) return;
                doc.content = this.editor.value;
                doc.updated = Date.now();
                this.markDirty(doc);
                this.updatePreview();
                this.updateWordCount();
            });
            this.nameInput.addEventListener('change', () => this.rename(this.nameInput.value));
            this.nameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault(); // focus moves now, so the newline would land in the editor
                    this.editor.focus();
                }
                if (e.key === 'Escape' && this.current) {
                    this.nameInput.value = this.current.name;
                    this.editor.focus();
                }
            });
            $('fileInput').addEventListener('change', async (e) => {
                const files = [...e.target.files];
                e.target.value = ''; // so the same file can be opened again
                await this.importFiles(files);
            });
            [$('newDoc'), $('newDocEmpty')].forEach((b) => b.addEventListener('click', () => this.createDocument()));
            [$('openFiles'), $('openFilesEmpty')].forEach((b) => b.addEventListener('click', () => this.pickFiles('.md,.markdown,.txt')));
            document.querySelectorAll('[data-session="save"]').forEach((b) => b.addEventListener('click', () => this.saveSession()));
            document.querySelectorAll('[data-session="open"]').forEach((b) => b.addEventListener('click', () => this.pickFiles('.json')));
            VIEWS.forEach((view) => {
                const collapse = document.querySelector(`[data-collapse="${view}"]`);
                const expand = document.querySelector(`[data-expand="${view}"]`);
                collapse.addEventListener('click', () => { this.setCollapsed(view, true); expand.focus(); });
                expand.addEventListener('click', () => { this.setCollapsed(view, false); collapse.focus(); });
            });
            this.search.addEventListener('input', () => this.renderList());
            $('combine').addEventListener('change', () => this.renderExportBar());
            $('deleteTicked').addEventListener('click', () => this.remove([...this.ticked]));
            $('clearTicked').addEventListener('click', () => { this.ticked.clear(); this.renderList(); });
            $('exportPdf').addEventListener('click', () => this.export(['pdf']));
            $('exportWord').addEventListener('click', () => this.export(['word']));
            $('exportAll').addEventListener('click', () => this.export(['pdf', 'word']));
            window.addEventListener('pagehide', () => this.flush());
            document.addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); });
            window.addEventListener('beforeunload', (e) => {
                if (this.dirty.size) this.flush();
                if (this.busy) e.preventDefault();
            });
            if (this.channel) this.channel.onmessage = () => this.reload();
        }
    }

    document.addEventListener('DOMContentLoaded', () => new MarkdownViewer().init());
})();
