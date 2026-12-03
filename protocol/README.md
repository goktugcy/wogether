# Watch Together protocol

The Rust protocol types live in `src/watch/protocol.rs`. The extension consumes `extension/protocol/generated.ts`. Regenerate the TypeScript after changing the schema.

```sh
cargo run --quiet --example export_protocol > extension/protocol/generated.ts
```

See [Protocol reference](../docs/protocol.md) for the wire format, lifecycle, and validation rules.
