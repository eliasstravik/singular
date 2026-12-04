# {{title}}

A desktop app for {{business}}, made with Tauri 2: a small native window that signs in in the system's browser and
calls the business's Singular. It ships no screens of its own beyond this starter's; the business's screens stay in
plugins.

- Run it against dev: `singular client dev {{name}}` (or `SINGULAR_ADDRESS=http://127.0.0.1:4100 npm run dev`).
- Build the unsigned Linux package with `singular client build {{name}}`. Install Rust and Tauri’s Linux prerequisites, including WebKitGTK 4.1.
- The real address: set `SINGULAR_ADDRESS` when building, and put it in `src-tauri/capabilities/default.json`
  (the window may call only the addresses listed there).
- CI saves an unsigned Linux `.deb`. To share it, an owner or admin uploads it with `clients.release` and `clients.release_done`. Team members download the new package from `/get/{{name}}` and install it over the old one.
