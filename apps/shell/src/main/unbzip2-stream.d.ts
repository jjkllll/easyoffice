/** unbzip2-stream ships no types; it exports one function returning a Transform. */
declare module 'unbzip2-stream' {
  import type { Transform } from 'node:stream'
  function unbzip2(): Transform
  export default unbzip2
}
