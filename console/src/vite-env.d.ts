interface ImportMetaEnv {
  readonly HATAGO_BUILD: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.svg" {
  const src: string;
  export default src;
}
