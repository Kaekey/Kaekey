<!-- Plain-language "?" explainer popover with optional lightweight SVG mini-diagrams. -->
<script lang="ts">
  export type HelpDiagram = "rt" | "deadzone" | "dks" | "socd" | "lut" | "debounce";

  let { term, text, tip, diagram }: {
    term: string;
    text: string;
    tip?: string;
    diagram?: HelpDiagram;
  } = $props();

  let open = $state(false);
  let root: HTMLSpanElement;
</script>

<svelte:window
  onclick={(e) => { if (open && root && !root.contains(e.target as Node)) open = false; }}
  onkeydown={(e) => { if (open && e.key === "Escape") open = false; }} />

<span class="helptip" bind:this={root}>
  <button type="button" class="helptip-btn" class:open aria-label="Explain {term}" aria-expanded={open}
    onclick={(e) => { e.stopPropagation(); open = !open; }}>?</button>
  {#if open}
    <div class="helptip-pop" role="dialog" aria-label={term}>
      <div class="helptip-head">
        <strong>{term}</strong>
        <button type="button" class="helptip-close" aria-label="Close explanation" onclick={() => (open = false)}>×</button>
      </div>
      {#if diagram === "rt"}
        <svg class="helptip-svg" viewBox="0 0 220 68" aria-hidden="true">
          <line x1="14" y1="12" x2="206" y2="12" stroke="var(--line)" stroke-dasharray="3 3" />
          <line x1="14" y1="56" x2="206" y2="56" stroke="var(--line)" />
          <path d="M18 14 L62 50 L92 34 L126 52 L162 28 L198 14" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linejoin="round" />
          <circle cx="62" cy="50" r="3.5" fill="var(--ok)" />
          <circle cx="92" cy="34" r="3.5" fill="var(--warn)" />
          <circle cx="126" cy="52" r="3.5" fill="var(--ok)" />
          <text x="18" y="9" fill="var(--muted)" font-size="8.5">Rest (0 mm)</text>
          <text x="64" y="64" fill="var(--ok)" font-size="8.5">Press ↓</text>
          <text x="86" y="26" fill="var(--warn)" font-size="8.5">Release ↑</text>
          <text x="128" y="64" fill="var(--ok)" font-size="8.5">Re-press ↓</text>
        </svg>
      {:else if diagram === "deadzone"}
        <svg class="helptip-svg" viewBox="0 0 220 56" aria-hidden="true">
          <rect x="14" y="16" width="192" height="18" rx="6" fill="var(--panel-2)" stroke="var(--line)" />
          <rect x="14" y="16" width="28" height="18" rx="6" fill="var(--warn)" opacity="0.35" />
          <rect x="176" y="16" width="30" height="18" rx="6" fill="var(--warn)" opacity="0.35" />
          <rect x="42" y="16" width="134" height="18" fill="var(--accent)" opacity="0.22" />
          <text x="16" y="11" fill="var(--warn)" font-size="8.5">Top DZ</text>
          <text x="84" y="28" fill="var(--text)" font-size="9" font-weight="600">Active travel</text>
          <text x="166" y="11" fill="var(--warn)" font-size="8.5">Bottom DZ</text>
          <text x="14" y="48" fill="var(--muted)" font-size="8.5">Ignored top wobble</text>
          <text x="132" y="48" fill="var(--muted)" font-size="8.5">Ignored bottom noise</text>
        </svg>
      {:else if diagram === "dks"}
        <svg class="helptip-svg" viewBox="0 0 220 64" aria-hidden="true">
          <line x1="16" y1="32" x2="204" y2="32" stroke="var(--line)" stroke-width="2" />
          <circle cx="34" cy="32" r="5" fill="var(--accent)" />
          <circle cx="96" cy="32" r="5" fill="var(--ok)" />
          <circle cx="148" cy="32" r="5" fill="var(--warn)" />
          <circle cx="192" cy="32" r="5" fill="var(--muted)" />
          <text x="18" y="18" fill="var(--accent)" font-size="8.5">1. Half press</text>
          <text x="74" y="52" fill="var(--ok)" font-size="8.5">2. Bottom out</text>
          <text x="128" y="18" fill="var(--warn)" font-size="8.5">3. Lift up</text>
          <text x="170" y="52" fill="var(--muted)" font-size="8.5">4. Release</text>
        </svg>
      {:else if diagram === "socd"}
        <svg class="helptip-svg" viewBox="0 0 220 56" aria-hidden="true">
          <rect x="16" y="12" width="38" height="28" rx="6" fill="var(--panel-2)" stroke="var(--muted)" />
          <text x="35" y="30" text-anchor="middle" fill="var(--muted)" font-size="12" font-weight="700">A</text>
          <text x="64" y="30" fill="var(--muted)" font-size="11">+</text>
          <rect x="78" y="12" width="38" height="28" rx="6" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.8" />
          <text x="97" y="30" text-anchor="middle" fill="var(--text)" font-size="12" font-weight="700">D</text>
          <text x="126" y="30" fill="var(--muted)" font-size="11">→</text>
          <rect x="142" y="12" width="64" height="28" rx="6" fill="var(--ok)" opacity="0.2" stroke="var(--ok)" />
          <text x="174" y="30" text-anchor="middle" fill="var(--ok)" font-size="10.5" font-weight="700">D wins</text>
          <text x="16" y="52" fill="var(--muted)" font-size="8.5">Holding A then tapping D cancels A immediately</text>
        </svg>
      {:else if diagram === "lut"}
        <svg class="helptip-svg" viewBox="0 0 220 62" aria-hidden="true">
          <line x1="22" y1="50" x2="206" y2="50" stroke="var(--line)" />
          <line x1="22" y1="10" x2="22" y2="50" stroke="var(--line)" />
          <path d="M24 46 C 92 44, 150 30, 202 12" fill="none" stroke="var(--accent)" stroke-width="2.2" />
          <path d="M24 48 C 96 47, 152 38, 202 24" fill="none" stroke="var(--accent-2)" stroke-width="2" stroke-dasharray="4 3" />
          <text x="26" y="16" fill="var(--muted)" font-size="8.5">Flux (Gs)</text>
          <text x="150" y="60" fill="var(--muted)" font-size="8.5">Travel (mm)</text>
          <text x="126" y="20" fill="var(--accent)" font-size="8.5">Strong magnet</text>
          <text x="126" y="42" fill="var(--accent-2)" font-size="8.5">Soft magnet</text>
        </svg>
      {:else if diagram === "debounce"}
        <svg class="helptip-svg" viewBox="0 0 220 52" aria-hidden="true">
          <path d="M16 38 L46 38 L52 14 L58 32 L64 16 L70 26 L76 14 L204 14" fill="none" stroke="var(--warn)" stroke-width="1.8" />
          <path d="M16 42 L76 42 L76 18 L204 18" fill="none" stroke="var(--ok)" stroke-width="2" stroke-dasharray="4 2" />
          <text x="48" y="10" fill="var(--warn)" font-size="8.5">Bounce</text>
          <text x="120" y="34" fill="var(--ok)" font-size="8.5">Clean single press</text>
        </svg>
      {/if}
      <p class="helptip-text">{text}</p>
      {#if tip}
        <p class="helptip-tip"><strong>Tip:</strong> {tip}</p>
      {/if}
    </div>
  {/if}
</span>
