# Contributing

Use English for code, UI, documentation, issue descriptions, and commit messages. Keep platform-specific code in its adapter, keep room authority on the server, and keep guest tokens out of page-world code. See the [development guide](docs/development.md) for commands and [test matrix](docs/testing.md) for behavior to verify.

Run Rust formatting, linting, and tests and the extension type, lint, and test commands before opening a pull request. Changes to the protocol must regenerate the TypeScript definitions. Changes to player behavior should include a reproducible fixture or a recorded platform test result. Use isolated legitimate streaming profiles for manual testing.
