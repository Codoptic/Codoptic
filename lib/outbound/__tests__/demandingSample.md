# Release notes for Codoptic 🚀 — `v2.0` & friends

Intro with **bold**, *italic*, ~~gone~~, ~one tilde~, __dunder__, and 2*3*4 arithmetic. Maths: $x^2 + y^2 = z^2$ and \(a+b\).
Raw HTML: <kbd>Ctrl</kbd> + <b>save</b>, <script>alert(1)</script>, <span style="color:red">red</span>, <br>, and <details><summary>More</summary>hidden body</details>.
Hard break follows
on a new line. Emoji: 👩🏽‍💻 🇦🇺 ✅ ❌.

Right-to-left: مرحبا بالعالم — mixed with English and 数字 123.

1. First item
   - nested bullet with `code`
     1. deeper ordered item
        > quote inside a list
   - sibling with [a link [with brackets] (and parens)](https://example.com/a_(b))
2. Second item

   Loose paragraph in item two.

- [x] task done
- [ ] task open
  - [ ] nested open task

* star list
+ plus list (new list)

| Column | Pipe \| escaped | Code | Num |
|:-------|:---------------:|------|----:|
| `a|b` | x | `echo "a|b"` | 1 |
| long cell that goes on and on and on and on and on and on and on and on and on | y | `` a`b `` | 22222 |
| 中文表格单元 | ✅ | `*` | 3 |

> Quote with code:
>
> ```python
> def f():
>     return "> not a quote"
> ```
>
> - quoted list item
>   - nested quoted item

```ts
const x: number = 1; // typed fence
```

````md
Outer fence with an inner fence:
```ts
inside()
```
````

```
no language block with *stars* and `ticks`
```

Reference links: [docs][1], [again][Docs], ![logo][img] and footnote[^note].

[1]: https://example.com/docs
[Docs]: https://example.com/docs2 "Title"
[img]: https://example.com/logo.png
[^note]: The footnote text.

Bare link https://example.com/path?x=1&y=2 and mailto:team@example.com and www.example.org.

Inline `code with `` backticks `` and `*stars*` here.

<!-- html comment -->
Heading inside text:
# Not a heading? (it is after a line)

Setext heading
--------------

***

Escapes: \*not italic\*, \_no\_, \# not heading, a & b < c > d.

Dollar $ and &amp; entity and &copy; entity.

~~~
tilde fence with ``` inside
~~~

```unclosed-language-here
This fence is never closed, so it runs to the end of the message.
[link in code](https://not-a-link.example)
