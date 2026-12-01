fn main() {
    // The engine binary's suffix, for the live test in main.rs.
    println!("cargo:rustc-env=TARGET_TRIPLE={}", std::env::var("TARGET").unwrap());
    tauri_build::build()
}
