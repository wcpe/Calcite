import { readFile, rm } from 'node:fs/promises';
import { ClientCore, sleep } from './client-core.js';
import { ProbeError, type ProbeServer } from './probe-server.js';
import { VideoRecorder, type ProbeRecordStartResult, type ProbeRecordStopResult } from './recorder.js';
import { executeStoryboard } from './storyboard.js';
import { WindowInput } from './window-input.js';
import {
  CalciteError,
  type ArthasMapped,
  type ArthasObservation,
  type ArthasOutput,
  type ArthasStatus,
  type ArthasTask,
  type AttackResult,
  type BlockFace,
  type BlockInfo,
  type BlockPosition,
  type BlockSearch,
  type BlockSearchResult,
  type ChatLine,
  type ClickMode,
  type ContainerInfo,
  type CraftResult,
  type DigResult,
  type EntityInfo,
  type EntityQuery,
  type ExtensionCommand,
  type ExtensionInfo,
  type GameEvent,
  type GameState,
  type HitTarget,
  type InventoryInfo,
  type ItemDetails,
  type ItemInfo,
  type KeyPressOptions,
  type LogLine,
  type MouseClickOptions,
  type MouseMoveOptions,
  type MoveControls,
  type PanLookOptions,
  type Phase,
  type RecordOptions,
  type RecordingResult,
  type RecordingStatus,
  type Storyboard,
  type StoryboardResult,
  type StoryboardRunOptions,
  type Surroundings,
  type TaskStatus,
  type TransferResult,
  type VisualSampleBatch,
  type VisualSamplingStart,
  type VisualSample,
  type VisualSnapshot,
  type VisualWindow,
  type WalkOptions,
  type WalkResult,
} from './types.js';

export * from './types.js';
export { installVersion, type InstallOptions } from './install.js';

/**
 * One Minecraft client controlled by Calcite.
 *
 * Events: 'phase' (Phase), 'log' (LogLine), 'chat' (ChatLine), 'state' (GameState), 'event' (GameEvent),
 * 'exit' (code).
 *
 * Long actions ({@link walkTo}, {@link dig}, {@link craft}, a continuous {@link attack}) run one at a time:
 * starting another, or {@link stopActions}, cancels the running one, whose promise then rejects with code
 * "cancelled".
 */
export class Client extends ClientCore {
  async state(): Promise<GameState> {
    const state = await this.requireProbe().request<GameState>('state');
    this.lastState = state;
    this.recordGraphics(state.graphics);
    return state;
  }

  async entities(query: EntityQuery = {}): Promise<EntityInfo[]> {
    const list = await this.requireProbe().request<EntityInfo[]>(
      'entities',
      {
        radius: query.radius ?? 0,
        ...(query.type ? { type: query.type } : {}),
        limit: query.type || query.uuid || query.name ? 0 : (query.limit ?? 0),
        includeSelf: !!query.includeSelf,
      },
      20_000,
    );
    const type = query.type ? (query.type.includes(':') ? query.type : `minecraft:${query.type}`).toLowerCase() : undefined;
    const name = query.name?.toLowerCase();
    let result = list.filter(
      (e) =>
        (!type || e.type.toLowerCase() === type) &&
        (!query.uuid || e.uuid === query.uuid) &&
        (!name || (e.name ?? '').toLowerCase().includes(name) || (e.customName ?? '').toLowerCase().includes(name)),
    );
    if (query.limit && query.limit > 0) result = result.slice(0, query.limit);
    return result;
  }

  async chat(message: string): Promise<void> {
    if (!message || message.length > 256) throw new CalciteError('bad_message', 'Chat message must be 1-256 characters');
    await this.requireProbe().request('chat', { message });
  }

  async command(command: string): Promise<void> {
    if (!command.trim()) throw new CalciteError('bad_command', 'Command is empty');
    await this.requireProbe().request('command', { command: command.trim() });
  }

  async respawn(): Promise<void> {
    await this.requireProbe().request('respawn');
  }

  // ------------------------------------------------------------------ actions

  /** Turns the player to an absolute rotation (degrees; yaw 0 = south, pitch -90 = up) or towards a point. */
  async look(to: { yaw?: number; pitch?: number } | { x: number; y: number; z: number }): Promise<{ yaw: number; pitch: number }> {
    for (const [key, value] of Object.entries(to)) {
      if (!Number.isFinite(value)) throw new CalciteError('bad_request', `look: ${key} must be a finite number, got ${String(value)}`);
    }
    return this.requireProbe().request('look', to);
  }

  /**
   * Holds movement controls until changed (or for {@code ticks} game ticks, 20 per second). Pass false to release
   * a control; {@link stop} releases all of them.
   */
  async move(controls: MoveControls, opts: { ticks?: number } = {}): Promise<MoveControls & { releaseInTicks?: number }> {
    return this.requireProbe().request('move', { ...controls, ticks: opts.ticks ?? 0 });
  }

  /** Releases every control and cancels the running action (walkTo, dig, craft, held use). */
  async stopActions(): Promise<void> {
    await this.requireProbe().request('stop');
  }

  /** The running action and its progress. */
  async task(): Promise<TaskStatus> {
    return this.requireProbe().request('task');
  }

  /**
   * Walks to (x, z), finding a path through the loaded terrain: around walls, up steps and slabs, down drops
   * of up to three blocks, across water, never into lava or fire. The path is planned again when the player
   * is pushed off it. Resolves when within {@code range}, or with {@code arrived: false} and a reason.
   */
  async walkTo(x: number, z: number, opts: WalkOptions = {}): Promise<WalkResult> {
    const { timeoutMs = 60_000, ...rest } = opts;
    return this.requireProbe().request('walk_to', { x, z, ...rest, timeoutMs }, timeoutMs + 15_000);
  }

  /**
   * Left click: attacks the entity (facing it first) or whatever the crosshair points at. A hit does damage in
   * proportion to the attack cooldown (the result's {@code strength}, 0 to 1), so hitting in a tight loop barely
   * hurts, so by default ({@code charged}) it first waits (up to {@code timeoutMs}, default 2 s) until the cooldown is
   * full; pass {@code charged: false} for an immediate click.
   *
   * With {@code seconds} and an entity, keeps hitting it like a player would: the view follows it and every hit
   * lands at full strength, until it dies, walks more than 6 blocks away ({@code out_of_reach}) or the time is up.
   * Hit it while it is moving instead of calling attack() in a loop; use {@code background} on the MCP tool to
   * follow it with get_task.
   */
  async attack(
    entityId?: number,
    opts: { charged?: boolean; timeoutMs?: number; seconds?: number; stopOnDamage?: boolean } = {},
  ): Promise<AttackResult> {
    const { charged = true, timeoutMs = 2000, seconds, stopOnDamage = false } = opts;
    if (seconds !== undefined && !(seconds > 0)) throw new CalciteError('bad_request', 'attack: seconds must be positive');
    if (seconds !== undefined && entityId === undefined)
      throw new CalciteError('bad_request', 'attack: seconds needs an entityId to keep hitting');
    const ticks = seconds === undefined ? 0 : Math.max(1, Math.round(seconds * 20));
    return this.requireProbe().request(
      'attack',
      {
        ...(entityId === undefined ? {} : { entityId }),
        charged,
        timeoutMs,
        ...(ticks ? { ticks } : {}),
        stopOnDamage,
      },
      seconds === undefined ? timeoutMs + 15_000 : seconds * 1000 + 15_000,
    );
  }

  /**
   * Right click: interacts with an entity, a block (opening chests, pressing buttons, placing the held block
   * against that face) or, with no target, whatever the crosshair points at / the held item in the air.
   * {@code holdTicks} keeps the button pressed afterwards (eating, drinking, drawing a bow, shields).
   */
  async use(target: { entityId?: number; block?: BlockPosition & { face?: BlockFace }; holdTicks?: number } = {}): Promise<HitTarget> {
    const { block, ...rest } = target;
    return this.requireProbe().request('use', { ...rest, ...(block ?? {}) });
  }

  /** Mines a block like a player (holding left click, taking the real break time). */
  async dig(block: BlockPosition & { face?: BlockFace }, opts: { stopOnDamage?: boolean; timeoutMs?: number } = {}): Promise<DigResult> {
    const { timeoutMs = 30_000, stopOnDamage } = opts;
    return this.requireProbe().request('dig', { ...block, stopOnDamage, timeoutMs }, timeoutMs + 15_000);
  }

  /** Loaded blocks matching ids or patterns around the player, nearest first. */
  async findBlocks(search: BlockSearch): Promise<BlockSearchResult> {
    return this.requireProbe().request('find_blocks', { ...search }, 20_000);
  }

  /** A top-down terrain map, nearby blocks and entities, biome, time and weather. */
  async surroundings(opts: { radius?: number } = {}): Promise<Surroundings> {
    return this.requireProbe().request('surroundings', { ...opts }, 20_000);
  }

  /**
   * Crafts at least {@code count} of an item through the recipe book, from ingredients in the inventory (a recipe
   * making four planks may overshoot). Recipes larger than 2×2 need a crafting table: an open one, or one within
   * reach that is opened and closed again. Only recipes the player has unlocked are known.
   */
  async craft(item: string, opts: { count?: number; timeoutMs?: number } = {}): Promise<CraftResult> {
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return this.requireProbe().request('craft', { item, count: opts.count ?? 1, timeoutMs }, timeoutMs + 15_000);
  }

  /** The block at a position as the client sees it. */
  async block(pos: BlockPosition): Promise<BlockInfo> {
    return this.requireProbe().request('block', { ...pos });
  }

  /** What the crosshair points at. */
  async target(): Promise<HitTarget> {
    return this.requireProbe().request('target');
  }

  async inventory(): Promise<InventoryInfo> {
    return this.requireProbe().request('inventory');
  }

  /**
   * One stack with the tooltip lines the client shows on hover: enchantments, lore, attributes, potion
   * effects, ... Without a slot it reads the held hotbar item; with {@code inventory: false} it reads a
   * window slot of the open container instead (an item's {@code menuSlot}).
   */
  async item(slot?: number, opts: { inventory?: boolean } = {}): Promise<ItemDetails> {
    return this.requireProbe().request('item', {
      ...(slot === undefined ? {} : { slot }),
      inventory: opts.inventory ?? true,
    });
  }

  /** Selects hotbar slot 0-8. */
  async selectSlot(slot: number): Promise<{ selected: number; item: ItemInfo | null }> {
    return this.requireProbe().request('select_slot', { slot });
  }

  /** Structured HUD readout: the actionbar overlay text and its remaining ticks. */
  async hud(): Promise<{ ready: boolean; actionbar?: string | null; actionbarTicks?: number }> {
    return this.requireProbe().request('hud', {});
  }

  /**
   * Presses an arbitrary key binding (e.g. {@code key.inventory} or plain {@code inventory}), optionally
   * holding it down for {@code ticks} ticks. The press edge (what tap-style keys like the inventory toggle
   * consume) and the held state are injected separately; vanilla key semantics decide which one a given
   * binding reacts to. Unknown bindings fail with the available list. Key names are matched exactly or
   * with the {@code key.} prefix stripped.
   */
  async keypress(key: string, opts: { ticks?: number; count?: number } = {}): Promise<{ key: string; clicks: number; holdTicks?: number }> {
    return this.requireProbe().request('keypress', { key, ticks: opts.ticks ?? 0, count: opts.count ?? 1 });
  }

  /**
   * The open screen (custom UIs included): its class and the window/gui-scale dimensions.
   * {@code null} screen means no screen is open.
   */
  async gui(): Promise<{
    screen: string | null;
    windowWidth?: number;
    windowHeight?: number;
    guiScaledWidth?: number;
    guiScaledHeight?: number;
  }> {
    return this.requireProbe().request('gui', {});
  }

  /** The probe's own window. Logical pixels are used for input, framebuffer pixels for recording. */
  async visualWindow(title = false): Promise<VisualWindow> {
    return this.requireProbe().request('visual.window', { title });
  }

  /** Read the window and game state together, without sending input. */
  async visualSnapshot(): Promise<VisualSnapshot> {
    return this.requireProbe().request('visual.snapshot');
  }

  /** Capture an initial snapshot and start sampling rendered frames. Drain regularly, then stop in finally. */
  async startVisualSampling(sampleMs = 40, mode: VisualSamplingStart['mode'] = 'periodic'): Promise<VisualSamplingStart> {
    const probe = this.requireProbe();
    const result = await probe.request<VisualSamplingStart>('visual.sampling.start', {
      sampleMs,
      everyFrame: mode === 'every-frame',
    });
    this.acceptSampleState(probe, result.session, this.sampleToState(result.initial), true);
    return result;
  }

  /** Detach the current batch without scheduling another game task. */
  async drainVisualSampling(session: string): Promise<VisualSampleBatch> {
    return this.takeVisualSamples(session, false);
  }

  /** Unregister the frame hook and return all remaining samples. */
  async stopVisualSampling(session: string): Promise<VisualSampleBatch> {
    return this.takeVisualSamples(session, true);
  }

  private async takeVisualSamples(session: string, stop: boolean): Promise<VisualSampleBatch> {
    const probe = this.requireProbe();
    try {
      const batch = await probe.request<VisualSampleBatch>(stop ? 'visual.sampling.stop' : 'visual.sampling.drain', { session });
      // A fast return to the title screen must not hide a disconnect earlier in the same batch.
      const latest = batch.samples.find((sample) => sample.screen === 'DisconnectedScreen') ?? batch.samples.at(-1);
      if (latest) this.acceptSampleState(probe, session, this.sampleToState(latest));
      if (stop) this.endVisualSession(probe, session);
      return batch;
    } catch (error) {
      this.endVisualSession(probe, session);
      throw error;
    }
  }

  private sampleToState(sample: VisualSample): GameState {
    return {
      ready: true,
      headless: false,
      inGame: sample.inGame,
      loading: sample.loading,
      screen: sample.screen,
      disconnectReason: sample.disconnectReason,
      fps: sample.fps,
      player: sample.player,
    };
  }

  /** Send one edge to the game's handlers. The probe checks the target again on the game thread. */
  async visualInput(
    event: { id: string; width: number; height: number; screen: string } & (
      | { kind: 'move'; x: number; y: number }
      | { kind: 'button'; button: number; down: boolean; mods: number }
      | { kind: 'key'; code: number; down: boolean; mods: number }
    ),
  ): Promise<void> {
    await this.requireProbe().request('visual.input', { ...event });
  }

  /** Wall-clock anchor of the first actual framebuffer sample, after FFmpeg connects. */
  async firstFramebufferFrame(): Promise<number> {
    const deadline = Date.now() + 10_000;
    do {
      const status = await this.requireProbe().request<{ active: boolean; firstFrameAt?: number; error?: string }>('record.status');
      if (!status.active || status.error || !this.recording()) {
        throw new CalciteError('record_failed', status.error ?? 'Framebuffer recorder stopped before the first frame');
      }
      if (status.firstFrameAt) return status.firstFrameAt;
      await sleep(25);
    } while (Date.now() < deadline);
    throw new CalciteError('record_failed', 'Timed out waiting for the first framebuffer sample');
  }

  /**
   * Clicks the open screen at window pixel {@code x}/{@code y} (the same space {@link screenshot} uses),
   * as a press+release pair; the probe converts to gui-scaled coordinates internally. This reaches custom
   * screens whose buttons are no container slots — aim straight off a screenshot. Fails with
   * {@code no_screen} when no screen is open.
   */
  async clickGui(x: number, y: number, opts: { button?: number } = {}): Promise<{ screen: string; x: number; y: number; button: number }> {
    return this.requireProbe().request('guiclick', { x, y, button: opts.button ?? 0 });
  }

  /**
   * Moves the pointer over the open screen at window pixel {@code x}/{@code y} (the same space
   * {@link screenshot} uses) without clicking, feeding the screen's own mouseMoved chain so hover-only
   * state such as item tooltips and button highlights updates. Fails with {@code no_screen} when no
   * screen is open.
   */
  async moveGui(x: number, y: number): Promise<{ screen: string; x: number; y: number; hovered?: boolean; hoveredItem?: string }> {
    return this.requireProbe().request('guimove', { x, y });
  }

  /**
   * Presses a key inside the open screen as a press+release pair. Unlike {@link keypress} — which injects the
   * key-mapping click edge that only gameplay-level consumption polls — this feeds the screen's own key event
   * chain: the inventory closes on its toggle key, every screen closes on Escape. {@code key} is a GLFW name
   * ("escape", "enter", "e", "f5", case-insensitive) or a raw key code as a decimal string. Fails with
   * {@code no_screen} when no screen is open and with {@code unknown_key} for unrecognized names.
   */
  async keyGui(key: string): Promise<{ screen: string; key: string; keyCode: number }> {
    return this.requireProbe().request('guikey', { key });
  }

  /**
   * Types text into the open screen (chat input, anvil rename, search boxes) through the screen's character
   * event chain — one event per codepoint, like a real keyboard. Fails with {@code no_screen} when no screen
   * is open.
   */
  async typeGui(text: string): Promise<{ screen: string; characters: number }> {
    return this.requireProbe().request('guitype', { text });
  }

  /** The open container (chest, furnace, villager trade, ...) or the inventory; {@code waitMs} waits for one to open. */
  async container(opts: { waitMs?: number } = {}): Promise<ContainerInfo> {
    const waitMs = opts.waitMs ?? 0;
    return this.requireProbe().request('container', { waitMs }, waitMs + 15_000);
  }

  /**
   * Clicks a slot of the open container (or the inventory). Modes: pickup (default; button 0 left, 1 right),
   * quick_move (shift click), swap (button = hotbar slot 0-8 or 40 for the offhand), clone, throw (button 1 =
   * whole stack), quick_craft, pickup_all. Slot -999 is outside the window. {@code slot} is a slot of the open window
   * (an inventory item's {@code menuSlot}); with {@code inventory} it is a slot as {@link inventory} numbers them
   * (0-8 hotbar, 9-35 main, 36-39 armor, 40 offhand), looked up in the window.
   */
  async click(slot: number, opts: { button?: number; mode?: ClickMode; inventory?: boolean } = {}): Promise<ContainerInfo> {
    return this.requireProbe().request('click', {
      slot,
      button: opts.button ?? 0,
      mode: opts.mode ?? 'pickup',
      inventory: !!opts.inventory,
    });
  }

  /**
   * Moves items between the open container and the inventory. Without count or slot whole stacks are
   * shift-clicked, so the game picks the slots (fuel goes into a furnace's fuel slot); otherwise up to
   * {@code count} items go into {@code slot} or the first slots that take them.
   */
  async transfer(item: string, opts: { to?: 'container' | 'inventory'; count?: number; slot?: number } = {}): Promise<TransferResult> {
    return this.requireProbe().request('transfer', { item, ...opts });
  }

  async closeContainer(): Promise<void> {
    await this.requireProbe().request('close_container');
  }

  /** Drops one item (or the whole stack) from the selected hotbar slot. */
  async drop(opts: { all?: boolean } = {}): Promise<ItemInfo> {
    return this.requireProbe().request('drop', { all: !!opts.all });
  }

  async setRender(enabled: boolean): Promise<void> {
    if (this.headless) throw new CalciteError('headless', 'This client runs without a renderer');
    await this.requireProbe().request('render', { enabled });
  }

  /** Takes a screenshot and returns the PNG. With {@code keep} the file stays in the game's screenshots folder. */
  async screenshot({ keep = false } = {}): Promise<{ path?: string; png: Buffer }> {
    if (this.headless) {
      throw new CalciteError(
        'headless',
        this.render === 'off'
          ? 'This client was started with render "off"; start it with render "on-demand" to take screenshots'
          : 'Screenshots need a renderer: offline accounts can only render on Linux (Xvfb); use a Microsoft account on Windows/macOS',
      );
    }
    const name = `calcite-${Date.now()}.png`;
    const path = await this.requireProbe().request<string>('screenshot', { name, settleFrames: 3, timeoutMs: 30_000 }, 45_000);
    const png = await readFile(path);
    if (keep) return { path, png };
    await rm(path, { force: true });
    return { png };
  }

  private recorderInstance: VideoRecorder | null = null;
  private windowInputInstance: WindowInput | null = null;

  private get recorder(): VideoRecorder {
    this.recorderInstance ??= new VideoRecorder({
      gameDir: this.gameDir,
      getDisplay: () => this.displayName,
      isHeadless: () => this.headless,
      isRenderDisabled: async () => {
        try {
          const live = await this.state();
          return live.noRender === true;
        } catch {
          return this.lastState?.noRender === true;
        }
      },
      setRender: (enabled) => this.setRender(enabled),
      startProbeRecording: (args) => this.requireProbe().request<ProbeRecordStartResult>('record.start', { ...args }, 20_000),
      stopProbeRecording: () => this.requireProbe().request<ProbeRecordStopResult>('record.stop', {}, 30_000),
    });
    return this.recorderInstance;
  }

  private get windowInput(): WindowInput {
    this.windowInputInstance ??= new WindowInput({
      getDisplay: () => this.displayName,
      isHeadless: () => this.headless,
      getCachedRegion: () => this.recorderInstance?.status()?.region,
      getRotation: async () => {
        const s = await this.state();
        return { yaw: s.player?.yaw ?? 0, pitch: s.player?.pitch ?? 0 };
      },
      setRotation: (rot) => this.look(rot),
    });
    return this.windowInputInstance;
  }

  protected override async beforeCleanup(): Promise<void> {
    await this.recorderInstance?.stopIfActive();
    this.windowInputInstance?.reset();
  }

  protected override activeRecording(): RecordingStatus | undefined {
    return this.recorderInstance?.status() ?? undefined;
  }

  /** Returns the active video recording status, or null when not recording. */
  recording(): RecordingStatus | null {
    return this.recorderInstance?.status() ?? null;
  }

  /**
   * Starts recording the client to an MP4 file (cross-platform OpenGL framebuffer PBO readback or Linux X11 x11grab).
   * Temporarily turns rendering on when the client is in "on-demand" mode and restores it on {@link stopRecording}.
   */
  async startRecording(opts: RecordOptions = {}): Promise<RecordingStatus> {
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    return this.recorder.start(opts);
  }

  /** Stops the active video recording, finalizes the MP4 container, and returns metadata. */
  async stopRecording(): Promise<RecordingResult> {
    return this.recorder.stop();
  }

  /**
   * Records a fixed-length MP4 clip of {@code durationMs} milliseconds.
   * Under {@code clock: 'fixed'}, captures exactly {@code round(durationMs / 1000 * fps)} frames with deterministic 1/fps steps.
   */
  async recordClip(durationMs: number, opts: RecordOptions = {}): Promise<RecordingResult> {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new CalciteError('bad_request', `durationMs must be a positive number (got ${durationMs})`);
    }
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    if (opts.clock === 'fixed') {
      return this.recorder.recordFixedClip(durationMs, opts);
    }
    await this.startRecording(opts);
    try {
      await sleep(durationMs);
      return await this.stopRecording();
    } catch (err) {
      await this.recorder.stopIfActive();
      throw err;
    }
  }

  /** Focuses the Minecraft X11 window (Linux X11/Xvfb with xdotool). */
  async focusWindow(): Promise<void> {
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    await this.windowInput.focus();
  }

  /** Moves the X11 mouse cursor over the client window (optional smooth cubic easing). */
  async mouseMove(x: number, y: number, opts: MouseMoveOptions = {}): Promise<void> {
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    await this.windowInput.mouseMove(x, y, opts);
  }

  /** Clicks an X11 mouse button (1 = left, 2 = middle, 3 = right), optionally moving to (x, y) first. */
  async mouseClick(opts: MouseClickOptions = {}): Promise<void> {
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    await this.windowInput.mouseClick(opts);
  }

  /** Sends one or more X11 key presses to the client window (e.g. "Escape", "Return", "F3+t"). */
  async keyPress(key: string, opts: KeyPressOptions = {}): Promise<void> {
    if (this.phaseValue === 'idle' || this.phaseValue === 'stopped') {
      throw new CalciteError('not_running', `Client "${this.options.name}" is not running (phase ${this.phaseValue})`);
    }
    await this.windowInput.keyPress(key, opts);
  }

  /** Smoothly pans the player's camera rotation with cubic ease-in-out. */
  async panLook(opts: PanLookOptions): Promise<{ yaw: number; pitch: number }> {
    return this.windowInput.panLook(opts);
  }

  /** Executes a declarative JSON storyboard (from an object or a JSON file path) while recording video. */
  async runStoryboard(source: Storyboard | string, opts: StoryboardRunOptions = {}): Promise<StoryboardResult> {
    const { execute } = await import('./repl.js');
    return executeStoryboard(
      {
        executeLine: (line) => execute(this, line),
        startRecording: (recOpts) => this.startRecording(recOpts),
        stopRecording: () => this.stopRecording(),
        recording: () => this.recording(),
        focusWindow: () => this.focusWindow(),
        mouseMove: (x, y, moveOpts) => this.mouseMove(x, y, moveOpts),
        mouseClick: (clickOpts) => this.mouseClick(clickOpts),
        keyPress: (key, keyOpts) => this.keyPress(key, keyOpts),
        panLook: (panOpts) => this.panLook(panOpts),
        screenshot: () => this.screenshot(),
        waitFrames: async (count, timeoutMs = 60_000) => {
          await this.requireProbe().request('record.wait_frames', { count, timeoutMs }, timeoutMs + 10_000);
        },
      },
      source,
      opts,
    );
  }

  logsSince(opts: { since?: number; limit?: number; contains?: string; source?: LogLine['source'] } = {}): LogLine[] {
    const contains = opts.contains?.toLowerCase();
    return this.logs.since(
      opts.since,
      (l) => (!opts.source || l.source === opts.source) && (!contains || l.line.toLowerCase().includes(contains)),
      opts.limit,
    );
  }

  chatSince(since = 0, limit?: number): ChatLine[] {
    return this.chats.since(since, undefined, limit);
  }

  /** The newest sequence number; pass it as {@code since} later to get only what arrived after now. */
  get lastSeq(): number {
    return this.seq;
  }

  /** Game events received after {@code since}, optionally only those whose name matches {@code name} (regex). */
  eventsSince(opts: { since?: number; name?: string; limit?: number } = {}): GameEvent[] {
    const re = opts.name ? new RegExp(opts.name) : undefined;
    return this.events.since(opts.since, re && ((e) => re.test(e.name)), opts.limit);
  }

  /** Commands registered by extensions and mods, and the extension jars the probe loaded. */
  async extensions(): Promise<{ commands: ExtensionCommand[]; extensions: ExtensionInfo[] }> {
    return this.requireProbe().request('ext.list');
  }

  /** Calls an extension command, e.g. {@code call('hud.bossbars')}. */
  async call<T = unknown>(name: string, args: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<T> {
    return this.requireProbe().request<T>('ext.call', { name, args }, opts.timeoutMs ?? 30_000);
  }

  // ------------------------------------------------------------------ arthas

  private requireArthas(): ProbeServer {
    const probe = this.requireProbe();
    if (!this.arthasDir) {
      throw new CalciteError(
        'arthas_disabled',
        `Client "${this.options.name}" was started without arthas; launch it again with arthas: true`,
      );
    }
    return probe;
  }

  /** Whether Arthas is installed in the probe and started. */
  async arthasStatus(): Promise<ArthasStatus> {
    return this.requireArthas().request<ArthasStatus>('arthas.status', {}, 20_000);
  }

  /**
   * Runs one Arthas command ({@code thread}, {@code sc}, {@code jad}, {@code sysprop}, ...) in the game's JVM.
   *
   * <p>Returns as soon as Arthas has accepted it; poll {@link arthasTask} or pass {@code waitMs} to block. Long
   * observations belong in the background: {@code watch}/{@code trace} keep running until they match.</p>
   */
  async arthasExec(command: string, opts: { timeoutMs?: number; waitMs?: number } = {}): Promise<ArthasTask> {
    if (!command.trim()) throw new CalciteError('bad_request', 'Give an Arthas command');
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return this.requireArthas().request<ArthasTask>(
      'arthas.exec',
      { command: command.trim(), timeoutMs, waitMs: opts.waitMs ?? 0 },
      (opts.waitMs ?? 0) + 20_000,
    );
  }

  /** Evaluates an OGNL expression against the game's JVM. */
  async arthasOgnl(expression: string, opts: { timeoutMs?: number; waitMs?: number } = {}): Promise<ArthasTask> {
    if (!expression.trim()) throw new CalciteError('bad_request', 'Give an OGNL expression');
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return this.requireArthas().request<ArthasTask>(
      'arthas.ognl',
      { expression: expression.trim(), timeoutMs, waitMs: opts.waitMs ?? 0 },
      (opts.waitMs ?? 0) + 20_000,
    );
  }

  /** Runs {@code watch}, {@code trace}, {@code stack}, {@code monitor} or {@code tt} against one method. */
  async arthasObserve(
    kind: ArthasObservation,
    target: { className: string; methodName?: string; expression?: string; maxMatches?: number; expandLevel?: number },
    opts: { timeoutMs?: number; waitMs?: number } = {},
  ): Promise<ArthasTask> {
    if (!target.className.trim()) throw new CalciteError('bad_request', 'Give a className');
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return this.requireArthas().request<ArthasTask>(
      `arthas.${kind}`,
      { ...target, timeoutMs, waitMs: opts.waitMs ?? 0 },
      (opts.waitMs ?? 0) + 20_000,
    );
  }

  /** One task's state; {@code waitMs} blocks until it ends or the wait expires. */
  async arthasTask(taskId: string, opts: { waitMs?: number } = {}): Promise<ArthasTask> {
    return this.requireArthas().request<ArthasTask>('arthas.task', { taskId, waitMs: opts.waitMs ?? 0 }, (opts.waitMs ?? 0) + 20_000);
  }

  /** A slice of a task's rendered output, starting at {@code offset} characters. */
  async arthasOutput(taskId: string, opts: { offset?: number } = {}): Promise<ArthasOutput> {
    return this.requireArthas().request<ArthasOutput>('arthas.output', { taskId, offset: opts.offset ?? 0 }, 20_000);
  }

  async arthasCancel(taskId: string): Promise<ArthasTask> {
    return this.requireArthas().request<ArthasTask>('arthas.cancel', { taskId }, 20_000);
  }

  async arthasTasks(): Promise<ArthasTask[]> {
    return this.requireArthas().request<ArthasTask[]>('arthas.tasks', {}, 20_000);
  }

  async arthasStart(): Promise<ArthasStatus> {
    return this.requireArthas().request<ArthasStatus>('arthas.start', {}, 60_000);
  }

  /** Stops Arthas, cancelling its tasks and undoing every class enhancement. */
  async arthasStop(): Promise<ArthasStatus> {
    return this.requireArthas().request<ArthasStatus>('arthas.stop', {}, 30_000);
  }

  /**
   * Translates an official class (and optionally method) name into the name the running game uses.
   *
   * <p>The vanilla client is obfuscated: {@code net.minecraft.client.Minecraft} is {@code gfj} at runtime, and
   * every Arthas command needs the runtime name. Without a method name this resolves the class; a name that does
   * not resolve comes back with the closest matches, so a half-remembered name still leads somewhere.</p>
   */
  async arthasMapped(className: string, opts: { methodName?: string; limit?: number } = {}): Promise<ArthasMapped> {
    return this.requireArthas().request<ArthasMapped>(
      'arthas.mapped',
      { className, methodName: opts.methodName ?? '', limit: opts.limit ?? 20 },
      20_000,
    );
  }

  /**
   * Waits for a condition: a chat line matching {@code chat} (regex), a game event whose name matches
   * {@code event} (regex), an entity appearing/disappearing, a block as the client sees it (its {@code id}, or
   * {@code air}; a server-side setblock reaches the client a moment later), or a phase. Resolves with a description
   * of what matched.
   */
  async waitFor(
    cond: {
      chat?: string;
      event?: string;
      entity?: EntityQuery & { present?: boolean };
      block?: BlockPosition & { id?: string; air?: boolean };
      phase?: Phase;
    },
    timeoutMs = 30_000,
  ): Promise<{ matched: string; chat?: ChatLine; event?: GameEvent; entities?: EntityInfo[]; block?: BlockInfo }> {
    const deadline = Date.now() + timeoutMs;
    const chatRe = cond.chat ? new RegExp(cond.chat, 'i') : undefined;
    const eventRe = cond.event ? new RegExp(cond.event) : undefined;
    const startSeq = this.seq;
    for (;;) {
      if (chatRe) {
        const hit = this.chats.find(startSeq, (c) => chatRe.test(c.message));
        if (hit) return { matched: 'chat', chat: hit };
      }
      if (eventRe) {
        const hit = this.events.find(startSeq, (e) => eventRe.test(e.name));
        if (hit) return { matched: 'event', event: hit };
      }
      if (cond.phase && this.phase === cond.phase) return { matched: 'phase' };
      if (cond.entity && this.probeConnected) {
        const { present = true, ...query } = cond.entity;
        try {
          const found = await this.entities(query);
          if (present ? found.length > 0 : found.length === 0)
            return { matched: present ? 'entity_present' : 'entity_absent', entities: found };
        } catch (err) {
          if (!(err instanceof ProbeError) || !['not_ready', 'not_in_game'].includes(err.code)) throw err;
        }
      }
      if (cond.block && this.probeConnected) {
        const { id, air, ...pos } = cond.block;
        try {
          const found = await this.block(pos);
          const wantsAir = air ?? (id === undefined ? undefined : false);
          if (found.loaded !== false && (id === undefined || found.id === id) && (wantsAir === undefined || found.air === wantsAir))
            return { matched: 'block', block: found };
        } catch (err) {
          if (!(err instanceof ProbeError) || !['not_ready', 'not_in_game'].includes(err.code)) throw err;
        }
      }
      if (Date.now() > deadline) throw new CalciteError('timeout', `Condition not met within ${timeoutMs}ms`);
      if (['stopped', 'crashed'].includes(this.phase)) throw new CalciteError('not_running', `Client stopped (phase ${this.phase})`);
      await sleep(150);
    }
  }
}
