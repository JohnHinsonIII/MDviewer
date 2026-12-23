/* Document storage. Everything stays in this browser (IndexedDB). */
(function () {
    'use strict';

    const DB_NAME = 'mdviewer';
    const STORE = 'documents';

    function open() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    class DocumentStore {
        constructor() {
            this.db = null;
            this.persistent = false;
        }

        /* Falls back to memory only when the browser blocks storage. */
        async init() {
            try {
                this.db = await open();
                this.persistent = true;
            } catch (error) {
                console.warn('Storage unavailable, documents will not be kept:', error);
            }
        }

        run(mode, action) {
            return new Promise((resolve, reject) => {
                const tx = this.db.transaction(STORE, mode);
                const req = action(tx.objectStore(STORE));
                tx.oncomplete = () => resolve(req && req.result);
                tx.onerror = tx.onabort = () => reject(tx.error);
            });
        }

        async all() {
            if (!this.persistent) return [];
            const docs = await this.run('readonly', (s) => s.getAll());
            return docs.sort((a, b) => a.order - b.order);
        }

        /* All documents are written in one transaction. */
        async save(docs) {
            if (!this.persistent) return;
            await this.run('readwrite', (s) => { docs.forEach((d) => s.put(d)); });
        }

        async remove(ids) {
            if (!this.persistent) return;
            await this.run('readwrite', (s) => { ids.forEach((id) => s.delete(id)); });
        }
    }

    window.DocumentStore = DocumentStore;
})();
