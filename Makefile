.PHONY: test lint wasm demo app

test:
	cargo test --workspace

lint:
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets -- -D warnings
	npx tsc --noEmit -p .
	cd app && npx tsc --noEmit -p .

wasm:
	stellar contract build
	cp target/wasm32v1-none/release/nostro_*.wasm artifacts/
	@ls -l artifacts/*.wasm

demo:
	npm install
	npm run demo

app:
	npm run app
