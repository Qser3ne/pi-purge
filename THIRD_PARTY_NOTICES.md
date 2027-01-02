# Third-party notices

`pi-purge` adapts and bundles material from
[dsh-purge Community](https://github.com/kingcharleslzy-ai/dsh-purge) 1.9.13:

- `assets/prompt-inject.md` is a verbatim copy of the upstream default
  `prompt-inject.md` seed prompt (33,390 characters, SHA-256
  `3d0fd89d569fcc1c341066c8b88adadbd72c53574de66ddcc0374d14f998d58d`).
- `src/prompt.mjs` adapts the capability-selection protocol, boost block,
  tail anchor, retry frames and seed continuation text. The capability
  protocol's skill-loading sentence is adapted to Pi's native `read` tool;
  the other DSH-owned wording and layer order follow upstream.
- `src/retry.mjs` and `src/refusal.mjs` adapt refusal matching, delivery
  checks, the retry ladder and the single-text-body seed check.

Pi-native agent prompt sections, tool definitions and tool declarations are
not taken from the upstream project. All adapted upstream material is used
under the MIT License below.

The upstream project is licensed under the MIT License:

```text
MIT License

Copyright (c) 2026 小杨

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
