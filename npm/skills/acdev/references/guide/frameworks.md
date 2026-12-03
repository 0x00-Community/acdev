# Frameworks

Build the browser side of a framework project into a directory inside the project, then pass that directory to acdev. Set the manifest's `entry` to an HTML file relative to that frontend directory.

```sh
acdev check --web-root dist
acdev build --web-root dist --out package
acdev check package
```

For an app with a backend, declare its JavaScript or TypeScript source as `backend.entry` relative to the project. acdev packages it alongside the browser assets. See [Backend](backend.md) for the fetch contract, npm dependencies and native workers.

A regular browser has no `acde:` modules. Code shared between the browser and an acde window can use a dynamic import and handle its failure.

```js
const fs = await import('acde:fs').then(module => module.default, () => null)
if (fs) console.log(await fs.roots())
```
