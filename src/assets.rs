//! 把前端资源编译进可执行文件，运行时无需外部文件。

const HTML: &str = include_str!("../ui/index.html");
const CSS: &str = include_str!("../ui/app.css");
const JS: &str = include_str!("../ui/app.js");

pub fn html() -> String {
    HTML.replace("/*{{CSS}}*/", CSS).replace("/*{{JS}}*/", JS)
}