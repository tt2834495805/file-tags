// 把图标编进 exe 的资源段（资源管理器、快捷方式能显示）。
// 本机 binutils 的 windres 依赖 gcc 做预处理而环境里没有 gcc，
// 所以这里直接构造带 .rsrc 段的 COFF 对象——windres 干的也是这件事。
use std::path::PathBuf;

struct Res {
    ty: u32,
    name: u32,
    data: Vec<u8>,
}

fn main() {
    println!("cargo:rerun-if-changed=docs/file-tags.ico");
    println!("cargo:rerun-if-changed=src/icon.rgba");

    let ico = match std::fs::read("docs/file-tags.ico") {
        Ok(b) => b,
        Err(_) => {
            println!("cargo:warning=docs/file-tags.ico 不存在，跳过 exe 图标资源");
            return;
        }
    };
    let frames = match parse_ico(&ico) {
        Some(f) => f,
        None => {
            println!("cargo:warning=file-tags.ico 解析失败，跳过 exe 图标资源");
            return;
        }
    };

    let mut res: Vec<Res> = Vec::new();
    // 每个尺寸一帧 RT_ICON（id 从 1 开始）
    for (i, f) in frames.iter().enumerate() {
        res.push(Res {
            ty: 3,
            name: (i + 1) as u32,
            data: f.data.to_vec(),
        });
    }

    // RT_GROUP_ICON 把所有帧串起来（id = 1，Windows 取最小 id 当主图标）
    let mut grp = Vec::new();
    grp.extend_from_slice(&0u16.to_le_bytes()); // reserved
    grp.extend_from_slice(&1u16.to_le_bytes()); // type = icon
    grp.extend_from_slice(&(frames.len() as u16).to_le_bytes());
    for (i, f) in frames.iter().enumerate() {
        grp.push(f.w);
        grp.push(f.h);
        grp.push(f.colors);
        grp.push(0);
        grp.extend_from_slice(&f.planes.to_le_bytes());
        grp.extend_from_slice(&f.bpp.to_le_bytes());
        grp.extend_from_slice(&(f.data.len() as u32).to_le_bytes());
        grp.extend_from_slice(&((i + 1) as u16).to_le_bytes());
    }
    res.push(Res {
        ty: 14,
        name: 1,
        data: grp,
    });

    let (rsrc, fixups) = build_tree(&res);
    let obj = wrap_coff(&rsrc, &fixups);
    let out: PathBuf = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("app_res.o");
    if std::fs::write(&out, &obj).is_err() {
        println!("cargo:warning=写 app_res.o 失败，跳过 exe 图标资源");
        return;
    }
    let p = out.display().to_string().replace('\\', "/");
    println!("cargo:rustc-link-arg={p}");
}

struct Frame<'a> {
    w: u8,
    h: u8,
    colors: u8,
    planes: u16,
    bpp: u16,
    data: &'a [u8],
}

fn parse_ico(b: &[u8]) -> Option<Vec<Frame<'_>>> {
    if b.len() < 6 || u16::from_le_bytes([b[2], b[3]]) != 1 {
        return None;
    }
    let n = u16::from_le_bytes([b[4], b[5]]) as usize;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let o = 6 + i * 16;
        if o + 16 > b.len() {
            return None;
        }
        let size = u32::from_le_bytes([b[o + 8], b[o + 9], b[o + 10], b[o + 11]]) as usize;
        let off = u32::from_le_bytes([b[o + 12], b[o + 13], b[o + 14], b[o + 15]]) as usize;
        if off + size > b.len() {
            return None;
        }
        out.push(Frame {
            w: b[o],
            h: b[o + 1],
            colors: b[o + 2],
            planes: u16::from_le_bytes([b[o + 4], b[o + 5]]),
            bpp: u16::from_le_bytes([b[o + 6], b[o + 7]]),
            data: &b[off..off + size],
        });
    }
    Some(out)
}

/// 生成 .rsrc 段内容：三层资源目录（类型 → 名称 → 语言）+ 数据。
/// 返回段数据和所有 DataEntry.OffsetToData 字段的段内偏移（需要链接器填 RVA）。
fn build_tree(res: &[Res]) -> (Vec<u8>, Vec<u32>) {
    let mut sorted: Vec<&Res> = res.iter().collect();
    sorted.sort_by_key(|r| (r.ty, r.name));

    // 按类型分组
    let mut types: Vec<(u32, Vec<&Res>)> = Vec::new();
    for r in &sorted {
        match types.last_mut() {
            Some((t, v)) if *t == r.ty => v.push(r),
            _ => types.push((r.ty, vec![r])),
        }
    }

    // 目录区先排，再数据项，最后数据本体
    let mut off: u32 = 16 + 8 * types.len() as u32; // 根目录
    let mut type_off = Vec::new();
    for (_, names) in &types {
        type_off.push(off);
        off += 16 + 8 * names.len() as u32;
    }
    let mut name_off: Vec<Vec<u32>> = Vec::new();
    for (_, names) in &types {
        let mut v = Vec::new();
        for _ in names {
            v.push(off);
            off += 16 + 8; // 只有一个语言项
        }
        name_off.push(v);
    }
    let mut de_off: Vec<Vec<u32>> = Vec::new();
    for (_, names) in &types {
        let mut v = Vec::new();
        for _ in names {
            v.push(off);
            off += 16;
        }
        de_off.push(v);
    }
    let mut data_off: Vec<Vec<u32>> = Vec::new();
    for (_, names) in &types {
        let mut v = Vec::new();
        for r in names {
            off = (off + 3) & !3u32;
            v.push(off);
            off += r.data.len() as u32;
        }
        data_off.push(v);
    }

    let total = ((off + 3) & !3u32) as usize;
    let mut buf = vec![0u8; total];
    let mut fixups: Vec<u32> = Vec::new();

    let put16 = |b: &mut Vec<u8>, at: usize, v: u16| {
        b[at..at + 2].copy_from_slice(&v.to_le_bytes());
    };
    let put32 = |b: &mut Vec<u8>, at: usize, v: u32| {
        b[at..at + 4].copy_from_slice(&v.to_le_bytes());
    };

    // 根目录
    put16(&mut buf, 12, 0); // NamedEntries
    put16(&mut buf, 14, types.len() as u16);
    for (i, (t, _)) in types.iter().enumerate() {
        let e = 16 + i * 8;
        put32(&mut buf, e, *t);
        put32(&mut buf, e + 4, 0x8000_0000 | type_off[i]);
    }

    for (ti, (_, names)) in types.iter().enumerate() {
        let base = type_off[ti] as usize;
        put16(&mut buf, base + 12, 0);
        put16(&mut buf, base + 14, names.len() as u16);
        for (ni, r) in names.iter().enumerate() {
            let e = base + 16 + ni * 8;
            put32(&mut buf, e, r.name);
            put32(&mut buf, e + 4, 0x8000_0000 | name_off[ti][ni]);
        }

        for (ni, _) in names.iter().enumerate() {
            let nb = name_off[ti][ni] as usize;
            put16(&mut buf, nb + 12, 0);
            put16(&mut buf, nb + 14, 1);
            put32(&mut buf, nb + 16, 0); // 语言 0（中性）
            put32(&mut buf, nb + 20, de_off[ti][ni]);
        }

        for (ni, r) in names.iter().enumerate() {
            let de = de_off[ti][ni] as usize;
            // OffsetToData：先填段内偏移，链接器按重定位补上段基址 RVA
            put32(&mut buf, de, data_off[ti][ni]);
            put32(&mut buf, de + 4, r.data.len() as u32);
            put32(&mut buf, de + 8, 0); // CodePage
            put32(&mut buf, de + 12, 0);
            fixups.push(de as u32);

            let d = data_off[ti][ni] as usize;
            buf[d..d + r.data.len()].copy_from_slice(&r.data);
        }
    }

    (buf, fixups)
}

/// 最小 COFF：文件头 + 一个 .rsrc 节（纯数据，不用重定位）。
/// DataEntry.OffsetToData 先写段内偏移，链接完由 docs\fix-rsrc.ps1 补成 RVA。
fn wrap_coff(rsrc: &[u8], _fixups: &[u32]) -> Vec<u8> {
    const MACHINE_AMD64: u16 = 0x8664;
    const SCN_DATA_READ: u32 = 0x4000_0040; // CNT_INITIALIZED_DATA | MEM_READ

    let data_ptr = 60u32;
    let mut o = Vec::with_capacity(60 + rsrc.len());

    // IMAGE_FILE_HEADER
    o.extend_from_slice(&MACHINE_AMD64.to_le_bytes());
    o.extend_from_slice(&1u16.to_le_bytes()); // NumberOfSections
    o.extend_from_slice(&0u32.to_le_bytes()); // TimeDateStamp
    o.extend_from_slice(&0u32.to_le_bytes()); // PointerToSymbolTable
    o.extend_from_slice(&0u32.to_le_bytes()); // NumberOfSymbols
    o.extend_from_slice(&0u16.to_le_bytes()); // SizeOfOptionalHeader
    o.extend_from_slice(&0u16.to_le_bytes()); // Characteristics

    // IMAGE_SECTION_HEADER
    let mut name = [0u8; 8];
    name[..5].copy_from_slice(b".rsrc");
    o.extend_from_slice(&name);
    o.extend_from_slice(&(rsrc.len() as u32).to_le_bytes()); // VirtualSize
    o.extend_from_slice(&0u32.to_le_bytes()); // VirtualAddress
    o.extend_from_slice(&(rsrc.len() as u32).to_le_bytes()); // SizeOfRawData
    o.extend_from_slice(&data_ptr.to_le_bytes()); // PointerToRawData
    o.extend_from_slice(&0u32.to_le_bytes()); // PointerToRelocations
    o.extend_from_slice(&0u32.to_le_bytes()); // PointerToLinenumbers
    o.extend_from_slice(&0u16.to_le_bytes()); // NumberOfRelocations
    o.extend_from_slice(&0u16.to_le_bytes()); // NumberOfLinenumbers
    o.extend_from_slice(&SCN_DATA_READ.to_le_bytes());

    assert_eq!(o.len(), data_ptr as usize);
    o.extend_from_slice(rsrc);
    o
}