;; The sums of matcher() in bodyshift.mjs, which holds the compiled bytes.
(module
  (memory (import "m" "m") 1)
  ;; blocks of 16 pixels: at + 4k = where block k starts in the picture, body + 16k its gray levels, mask + 16k its pixels that count
  (func (export "sums") (param $at i32) (param $body i32) (param $mask i32) (param $n i32) (param $f i32) (param $out i32)
    (local $p v128) (local $b v128) (local $tf v128) (local $s v128) (local $q v128) (local $end i32)
    (local.set $end (i32.add (local.get $at) (i32.shl (local.get $n) (i32.const 2))))
    (block $done (loop $next
      (br_if $done (i32.ge_u (local.get $at) (local.get $end)))
      (local.set $p (v128.and (v128.load (local.get $mask)) (v128.load (i32.add (local.get $f) (i32.load (local.get $at))))))
      (local.set $b (v128.load (local.get $body)))
      (local.set $tf (i32x4.add (local.get $tf) (i32x4.add
        (i32x4.extadd_pairwise_i16x8_u (i16x8.extmul_low_i8x16_u (local.get $p) (local.get $b)))
        (i32x4.extadd_pairwise_i16x8_u (i16x8.extmul_high_i8x16_u (local.get $p) (local.get $b))))))
      (local.set $q (i32x4.add (local.get $q) (i32x4.add
        (i32x4.extadd_pairwise_i16x8_u (i16x8.extmul_low_i8x16_u (local.get $p) (local.get $p)))
        (i32x4.extadd_pairwise_i16x8_u (i16x8.extmul_high_i8x16_u (local.get $p) (local.get $p))))))
      (local.set $s (i32x4.add (local.get $s) (i32x4.extadd_pairwise_i16x8_u (i16x8.extadd_pairwise_i8x16_u (local.get $p)))))
      (local.set $at (i32.add (local.get $at) (i32.const 4)))
      (local.set $body (i32.add (local.get $body) (i32.const 16)))
      (local.set $mask (i32.add (local.get $mask) (i32.const 16)))
      (br $next)))
    (v128.store (local.get $out) (local.get $tf))
    (v128.store offset=16 (local.get $out) (local.get $s))
    (v128.store offset=32 (local.get $out) (local.get $q))))
