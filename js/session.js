/* Session files: every document and the export choices as one JSON file, to carry to another browser. */
(function () {
    'use strict';

    const FORMAT = 'mdviewer-session';
    const VERSION = 1;

    function build(state) {
        const documents = state.docs.map(({ id, name, content, created, updated }) => ({ id, name, content, created, updated }));
        return JSON.stringify({
            format: FORMAT,
            version: VERSION,
            savedAt: new Date().toISOString(),
            current: state.current,
            ticked: state.ticked,
            combine: state.combine,
            combinedName: state.combinedName,
            documents
        }, null, 2);
    }

    /* Throws an error with a message for the person when the file is not a usable session. */
    function parse(text) {
        let data;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        if (!data || data.format !== FORMAT || !Array.isArray(data.documents)) {
            throw new Error('it is not an MDviewer session file');
        }
        if (data.version > VERSION) throw new Error('it was saved by a newer version of this app. Refresh the page and try again');
        const ids = new Set();
        const docs = data.documents.map((d) => {
            if (!d || typeof d.id !== 'string' || !d.id || ids.has(d.id)
                || typeof d.name !== 'string' || typeof d.content !== 'string' || !Number.isFinite(d.updated)) {
                throw new Error('the session file is damaged');
            }
            ids.add(d.id);
            return {
                id: d.id,
                name: d.name.trim().slice(0, 120) || 'Untitled',
                content: d.content,
                created: Number.isFinite(d.created) ? d.created : d.updated,
                updated: d.updated
            };
        });
        return {
            docs,
            current: data.current,
            ticked: Array.isArray(data.ticked) ? data.ticked : [],
            combine: data.combine !== false,
            combinedName: typeof data.combinedName === 'string' ? data.combinedName.slice(0, 120) : ''
        };
    }

    window.SessionFile = { build, parse };
})();
