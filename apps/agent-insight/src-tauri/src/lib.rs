pub mod auth;
pub mod category;
pub mod config;
pub mod db;
pub mod gaps;
pub mod gate;
pub mod identity;
pub mod privacy;
pub mod queries;
pub mod scanner;
pub mod sources;
pub mod store;
pub mod upload;

mod app;

pub fn run() {
    app::run()
}
