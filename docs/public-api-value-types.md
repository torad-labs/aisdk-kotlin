# Public API value types: pattern and references

Task reference for `CLAUDE.md` ("Public value types"). Read it when adding or reshaping a public type in `ai.torad:torad-aisdk`. The rules live in `CLAUDE.md`; this file holds the full pattern and the evidence behind it.

## Builder-fronted construct-type (the complete ABI-evolvable pattern)

A public `data class` with a DSL bolted on (the original `CallSettings`) does not fix the trap: its public constructor and `copy()` are still frozen.

```kotlin
@Poko public class CohereProviderSettings internal constructor(
    public val baseURL: String = "...",
    public val apiKey: String? = null,
    public val headers: Map<String, String> = emptyMap(),
)
public class CohereProviderSettingsBuilder internal constructor() {
    // private var + public SETTER METHODS: matches CallSettingsBuilder and avoids
    // the no-public-mutable-var gate (a public var here would fail the gate).
    private var baseURL: String = "..."
    private var apiKey: String? = null
    private var headers: Map<String, String> = emptyMap()
    public fun baseURL(value: String) { baseURL = value }
    public fun apiKey(value: String?) { apiKey = value }
    public fun headers(value: Map<String, String>) { headers = value }
    internal fun build() = CohereProviderSettings(baseURL, apiKey, headers)
}
public fun CohereProviderSettings(block: CohereProviderSettingsBuilder.() -> Unit = {}):
    CohereProviderSettings = CohereProviderSettingsBuilder().apply(block).build()
```

Result: no public positional constructor (internal), no `copy()`/`componentN()` (`@Poko`), construction through the DSL factory. Adding a field later means a builder property plus an internal-constructor parameter, with no ABI break.

## Why produced types keep a public constructor

Produced read-only `@Poko` types intentionally keep a public positional constructor. Appending a field is an accepted, ABI-dump-recorded change: it is compatible for every existing read site (the only thing a consumer does with a produced type) and it preserves consumer testability (fakes and fixtures for `AgentEvent`, `StreamEvent`, `MCPToolDefinition`). Construct-types differ because consumers build them, so a public constructor would freeze the parameter list. Decision record: `docs/reports/pre-beta-abi-audit.md` F1.

## Why not `data class`

Adding a constructor field changes the synthesized constructor signature and the synthesized `copy()` signature (and shifts `componentN()` unless you only append). Already-compiled callers hit `NoSuchMethodError` at link time.

References:

- JetBrains library-author guide, "Avoid using data classes in your API": <https://kotlinlang.org/docs/api-guidelines-backward-compatibility.html>
- OpenAI and Anthropic Java/Kotlin SDKs model response types as non-data immutable classes with builders, `JsonField` and `additionalProperties` (anthropic-sdk-java `Message.kt`; openai-java `*Params` and response types).
- AWS SDK for Kotlin design doc "Why not data classes?"; OkHttp/Square use regular class plus Builder; AndroidX strongly discourages data classes in library APIs.
- Jake Wharton, "Public API challenges in Kotlin" (the canonical reference; includes the "2D point" carve-out): <https://jakewharton.com/public-api-challenges-in-kotlin/>
