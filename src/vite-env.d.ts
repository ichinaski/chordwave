/// <reference types="vite/client" />

declare module 'signalsmith-stretch' {
  const SignalsmithStretch: (
    ctx: AudioContext,
    channelOptions?: AudioWorkletNodeOptions
  ) => Promise<AudioWorkletNode & Record<string, unknown>>;
  export default SignalsmithStretch;
}
