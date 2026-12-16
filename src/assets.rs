//! 把前端资源编译进可执行文件，运行时无需外部文件。
//!
//! 前端拆成了几个文件便于维护，但**共用同一个全局作用域**：这里按顺序拼成一个
//! script 再注入，所以拆分不引入模块系统、不改变变量可见性和执行顺序。
//! 新增文件时只要保证数组顺序和依赖顺序一致（状态 → 工具 → 渲染 → 交互 → IPC）。

const HTML: &str = include_str!("../ui/index.html");
const CSS: &str = include_str!("../ui/app.css");

const JS_PARTS: [&str; 8] = [
    include_str!("../ui/js/01-state.js"),
    include_str!("../ui/js/02-utils.js"),
    include_str!("../ui/js/03-render.js"),
    include_str!("../ui/js/04-events.js"),
    include_str!("../ui/js/05-ipc.js"),
    include_str!("../ui/js/06-mini.js"),
    include_str!("../ui/js/07-boot.js"),
    include_str!("../ui/js/08-features.js"),
];

pub fn html() -> String {
    let js = JS_PARTS.join("\n");
    HTML.replace("/*{{CSS}}*/", CSS).replace("/*{{JS}}*/", &js)
}