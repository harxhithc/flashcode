mod cache;
mod data;
mod engine;

#[cfg(test)]
mod tests;

pub use data::POPULAR_BOARD_FQBNS;
pub use engine::{BoardConfigOption, BoardConfigOptionValue, BoardInfo};
