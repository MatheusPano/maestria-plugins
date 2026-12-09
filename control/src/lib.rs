pub use tools::NAMES;
mod tools;

use maestria_plugin::{PluginBuilder, plugin};

pub fn build() -> PluginBuilder {
    let mut builder = plugin();
    for name in tools::NAMES {
        builder = builder.on_tool(*name, move |host, call| async move {
            Ok(tools::run(&host, &call).await)
        });
    }
    builder
}
