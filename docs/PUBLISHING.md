# npm release checklist

The existing CLI is dependency-free. GitHub Releases already distributes a tested
tarball; npm publication is a separate operation. This checklist uses npm's public
registry and preserves the CLI command `domain-scout`.

## First publication (maintainer, on your Mac)

1. Merge the release preparation PR only once its checks are green. Use a clean
   checkout of the merged `main` branch. Confirm that the checked-out version is
   the intended release.

   ```sh
   git checkout main
   git pull --ff-only
   git status --short
   node -p "require('./package.json').version"
   npm test
   npm run check:package -- dist
   npm publish ./dist/domain-scout-3.0.1.tgz --dry-run --access public
   ```

   The output should contain only package code, data and their redistribution
   notices, README, and package metadata. The package check installs this exact
   archive offline and verifies both help and version. Do not publish if the
   tests, smoke check or archive review fail.

2. Authenticate interactively using the maintainer's own npm account and complete
   any required two-factor verification. Never commit npm credentials.

   ```sh
   npm login --registry=https://registry.npmjs.org/
   npm whoami --registry=https://registry.npmjs.org/
   npm view domain-scout --registry=https://registry.npmjs.org/
   ```

   The registry reported that `domain-scout` was unpublished in 2021 at the time of
   preparation. A 404 is not proof that your account can claim the name. If it
   exists, verify ownership with `npm owner ls domain-scout`. Do not publish an
   overwrite of another maintainer's package. If npm rejects the name or ownership,
   stop and select a new package name (for example `domain-scout-cli` or a scope you
   own); update metadata, packaging, release filenames, and installation commands
   in one reviewed change. The installed command should remain `domain-scout`.

3. Publish the tested archive, not the working directory. This is the first actual
   public registry write; run it only once the name and account are correct.

   ```sh
   npm publish ./dist/domain-scout-3.0.1.tgz --access public
   ```

4. Verify the registry metadata points to this repository and the installed
   package works in a clean temporary directory. The fresh cache avoids a local
   cached package masking a failed registry publication.

   ```sh
   npm view domain-scout@3.0.1 name version repository.url dist.integrity --json
   scratch="$(mktemp -d)"
   npm exec --cache "$scratch/cache" --yes --package=domain-scout@3.0.1 -- domain-scout --version
   npm exec --cache "$scratch/cache" --yes --package=domain-scout@3.0.1 -- domain-scout --help
   ```

   Expected version: `3.0.1`. Check at least one real RDAP query before announcing.
   A registry outage or unknown result is not proof of a domain's availability.

5. Create/push the matching Git tag from the same merged commit (if it does not
   already exist); the existing multi-platform GitHub workflow creates the GitHub
   Release only after its matrix passes.

   ```sh
   git tag v3.0.1
   git push origin v3.0.1
   ```

## Subsequent releases

Bump the version in a reviewed PR and update the pinned installation examples.
Use the same test, packaging and verification gates, and never publish an already
used package version. To automate later, configure
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for this
repository and an explicitly selected GitHub Actions workflow; do not add a
long-lived publish token. No workflow currently publishes to npm.
