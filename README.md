# MDviewer

Markdown Pro: write, organize, combine and export Markdown documents in the browser.

**Live app:** https://johnhinsoniii.github.io/MDviewer

- Drag in one or many `.md`, `.markdown` or `.txt` files
- Create, search, rename, edit, reorder and delete documents (saved in your browser, never uploaded)
- Save a session (all documents and export choices) to a JSON file and open it in another browser
- Collapse the documents, editor or preview view to give the others more room
- Export to PDF, Word (`.docx`), or both at once with **Export All**
- Tick several documents to combine them into one file, or export each one separately

It is a static site with no build step. Open `index.html` directly, or serve the folder with any web server. GitHub Pages publishes `main`.

When you change anything in `css/` or `js/`, raise the `?v=` number on every link in `index.html` and `about.html`. Browsers keep files for up to 10 minutes, and a new number stops them from running an old script with a new page.

Developed by [John Hinson](https://github.com/JohnHinsonIII).
