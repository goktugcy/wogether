import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['.wxt/**', '.output/**'] },
  tseslint.configs.recommended,
);
