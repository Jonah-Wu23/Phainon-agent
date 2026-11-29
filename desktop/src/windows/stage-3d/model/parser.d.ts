declare module 'three/addons/libs/mmdparser.module.js' {
  export const MMDParser: {
    Parser: new () => {
      parsePmx(buffer: ArrayBuffer, leftToRight: boolean): import('./protocol').PmxData;
      parseVmd(buffer: ArrayBuffer, leftToRight: boolean): object;
    };
  };
}
