<script lang="ts">
  import FeatureGate from "../components/FeatureGate.svelte";
</script>

<div class="page">
  <FeatureGate feature="gamepad"
    why="Using analog keys as a game controller needs firmware support. This keyboard's firmware only exposes keyboard, media and configuration interfaces over USB, so there's no gamepad output to configure.">
    <!-- A driver that supports analog gamepad output lists "gamepad" and renders its settings here. -->
    <div></div>
  </FeatureGate>
</div>
