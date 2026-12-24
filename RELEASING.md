# Releasing opami-protect

Notes for maintainers. The publish workflow is `.github/workflows/publish.yml`. It is manual only and switched off until launch.

## Before launch

- Nothing is published, and the repo stays private.
- `"private": true` stays in `package.json`, so `npm publish` fails with EPRIVATE.
- Do not add an npm token. Publishing uses npm trusted publishing (OIDC).
- Do not push `v*` tags. `git ls-remote --tags origin 'v*'` must print nothing.
- Do not reserve the package name on npm.

## At launch (maintainers only, after the launch go)

1. Make the GitHub repo `opamiai/opami-protect-js` public.
2. Set the npm trusted publisher for `opami-protect` (GitHub Actions, `publish.yml`). No token is needed.
3. In a pull request, remove `"private": true` from `package.json`, and set the version in `package.json` and `src/version.ts` (they must match; a test checks). Update `CHANGELOG.md`. Merge it.
4. Tag `v<version>` on `main` and push the tag.
5. Run the `publish` workflow (Actions, publish, Run workflow, branch `main`). It builds, tests and runs `npm publish --provenance --access public`.
6. Verify: `npm view opami-protect version` prints the new version, `https://www.npmjs.com/package/opami-protect` shows the provenance badge, and your npm account owns the package.
7. Change the site cards in the same release.

## Later releases

1. In a pull request, bump the version in `package.json` and `src/version.ts`, and add a `CHANGELOG.md` entry. Merge it.
2. Tag `v<version>` on `main` and push the tag.
3. Run the `publish` workflow on `main`.
4. Verify with `npm view opami-protect version` and the provenance badge on npm.

## If something went wrong before launch

1. Remove the `NPM_TOKEN` secret if one was added.
2. Delete the tag locally (`git tag -d <tag>`) and on GitHub (`git push origin :refs/tags/<tag>`).
3. Check that `git ls-remote --tags origin 'v*'` prints nothing and that `npm view opami-protect` still returns 404.
