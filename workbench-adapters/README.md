# Compatibility tools

Pi implementation and build now live in `../pi-plugin`. Run `npm ci --prefix pi-plugin` and `npm test --prefix pi-plugin` from the repository root. Session and workbench module imports and the `dist/pi` installation output are retained for compatibility. Pi owns its terminal UI and the bundled macOS windows. Do not add new host logic here.
