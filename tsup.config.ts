import { defineConfig, type Options } from 'tsup';

// Keeps the npm builds under the size limit. Names, line breaks and tree-shaking markers stay.
const shortenSyntax: Options['esbuildOptions'] = (options) => {
  options.minifySyntax = true;
};

export default defineConfig([
  {
    entry: { 'checkout-button': 'src/index.ts' },
    format: ['iife'],
    globalName: 'MaytesCheckoutButton',
    target: 'es2020',
    platform: 'browser',
    sourcemap: true,
    minify: true,
    clean: true,
    dts: false,
    outExtension: () => ({ js: '.js' }),
    footer: { js: 'window.Maytes = MaytesCheckoutButton.Maytes;' },
  },
  {
    entry: { 'checkout-button': 'src/index.ts' },
    format: ['esm', 'cjs'],
    target: 'es2020',
    platform: 'browser',
    sourcemap: true,
    minify: false,
    esbuildOptions: shortenSyntax,
    clean: false,
    dts: true,
    outExtension: ({ format }) => ({ js: format === 'esm' ? '.mjs' : '.cjs' }),
  },
  {
    entry: { react: 'src/react/index.ts' },
    format: ['esm', 'cjs'],
    target: 'es2020',
    platform: 'browser',
    sourcemap: true,
    minify: false,
    esbuildOptions: shortenSyntax,
    clean: false,
    dts: true,
    external: ['react', 'react/jsx-runtime', '@maytes/checkout-button'],
    banner: { js: '"use client";' },
    outExtension: ({ format }) => ({ js: format === 'esm' ? '.mjs' : '.cjs' }),
  },
  {
    entry: { 'checkout-button.element': 'src/element.ts' },
    format: ['iife'],
    globalName: 'MaytesCheckoutButtonElement',
    target: 'es2020',
    platform: 'browser',
    sourcemap: true,
    minify: true,
    clean: false,
    dts: false,
    outExtension: () => ({ js: '.js' }),
  },
  {
    entry: { element: 'src/element.ts' },
    format: ['esm', 'cjs'],
    target: 'es2020',
    platform: 'browser',
    sourcemap: true,
    minify: false,
    esbuildOptions: shortenSyntax,
    clean: false,
    dts: true,
    external: ['@maytes/checkout-button'],
    outExtension: ({ format }) => ({ js: format === 'esm' ? '.mjs' : '.cjs' }),
  },
]);
