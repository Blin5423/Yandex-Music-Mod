/**
 * Типы для ресурсов, которые импортируются через Vite с суффиксом ?inline
 * (они возвращают строку, а не URL файла).
 */

declare module "*.css?inline" {
  const content: string;
  export default content;
}

declare module "*.png?inline" {
  const content: string;
  export default content;
}

declare module "*.svg?inline" {
  const content: string;
  export default content;
}
