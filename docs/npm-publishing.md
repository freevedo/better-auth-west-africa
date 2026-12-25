# Publishing to npm

The [Release workflow](../.github/workflows/release.yml) publishes each release to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers), so GitHub holds no npm token.

## First publish, once

Follow this order.

1. Merge the PR that adds this page. It makes release v0.4.0. Until step 2 is done, the README's npm install command does not work, so do it right after.
2. Wait for the Release run to finish, then publish v0.4.0 by hand, because npm only lets you add a trusted publisher to an existing package. You need git, Node 24 and pnpm. In a new folder:

   ```bash
   git clone --depth 1 --branch v0.4.0 https://github.com/freevedo/better-auth-west-africa.git first-publish
   cd first-publish
   pnpm install --frozen-lockfile
   pnpm build
   npm login
   npm publish --dry-run
   ```

   The dry run should list only `dist`, `LICENSE`, the two READMEs and `package.json`. If so, publish:

   ```bash
   npm publish
   ```

   Then check with `npm view better-auth-west-africa version` and look at the package page. Also run the [README's quick start](../README.md#quick-start) in an empty folder.

3. Wait until a `fix:` or `feat:` PR is ready to merge: a new trusted publisher expires unless its first publish succeeds within 2 days. If it expires, delete it and create it again. On npmjs.com, open the package settings, then **Trusted publisher**, **GitHub Actions**:
   - user: `freevedo`
   - repository: `better-auth-west-africa`
   - workflow filename: `release.yml`
   - environment: leave empty
   - tick direct `npm publish` (by default only `npm stage publish` is allowed)
4. In the GitHub repository, open **Settings**, **Secrets and variables**, **Actions**, **Variables**, and add `NPM_PUBLISH` with the value `true`. It is not a secret.
5. Merge that PR. The release publishes itself. If it was merged before step 4, run the Release workflow by hand on `main`.
6. Once that worked, in the package settings choose **Require two-factor authentication and disallow tokens**.

## When a publish fails

The version and tag stay. Fix the cause, then use **Re-run failed jobs** on that run while it is still the newest release.

If you changed `release.yml`, or a newer release exists, run the Release workflow by hand on `main` instead: a re-run uses the old workflow file, and npm refuses a version older than its latest. The manual run publishes the newest release only, so an older one that failed is skipped. It does nothing if npm already has it.

A published version can never be replaced: ship a new one.
