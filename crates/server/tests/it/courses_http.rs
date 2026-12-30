use axum::{
    body::Body,
    http::{Request, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use learnvault_core::Database;
use learnvault_server::{AppState, Config, build_router, hash_password};
use tempfile::TempDir;
use tower::ServiceExt;

fn config(temp: &TempDir) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("courses.sqlite").to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some("admin".to_owned());
    config.admin_password = Some("uma senha local muito segura".to_owned());
    config.cookie_secure = false;
    config
}

async fn login(app: &axum::Router) -> String {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

fn assert_private_no_store(response: &Response) {
    assert_eq!(
        response
            .headers()
            .get("cache-control")
            .and_then(|value| value.to_str().ok()),
        Some("private, no-store")
    );
}

async fn import(app: &axum::Router, cookie: &str, path: &std::path::Path) -> Response {
    app.clone()
        .oneshot(
            Request::post("/api/admin/courses")
                .header("origin", "http://localhost")
                .header("cookie", cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": path.to_str().unwrap() }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn json_body(response: Response) -> serde_json::Value {
    let body = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn course_import_rescan_and_removal_flow() {
    let temp = tempfile::tempdir().unwrap();
    let course = temp.path().join("01 - Física");
    std::fs::create_dir_all(course.join("Aula 1")).unwrap();
    std::fs::write(course.join("Aula 1/video.mp4"), b"video").unwrap();

    let server_config = config(&temp);
    let state = AppState::initialize(server_config.clone()).await.unwrap();
    let app = build_router(state);
    let cookie = login(&app).await;

    // With no courses registered the catalog is empty and the rescan is refused.
    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(catalog.status(), StatusCode::OK);
    let json = json_body(catalog).await;
    assert_eq!(json["nodes"], serde_json::json!([]));

    let empty_rescan = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty_rescan.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(empty_rescan).await["error"],
        "no_courses_registered"
    );

    let accepted = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("prefer", "respond-async")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(accepted.status(), StatusCode::ACCEPTED);
    let accepted = json_body(accepted).await;
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let response = app
                .clone()
                .oneshot(
                    Request::get(format!(
                        "/api/admin/catalog/rescan/{}",
                        accepted["id"].as_str().unwrap()
                    ))
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            let body = json_body(response).await;
            if body["complete"] == true {
                break body;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("job should finish");
    assert_eq!(result["error"], "no_courses_registered");

    // Importing without an origin is refused as CSRF; with an origin, it registers the course.
    let no_origin = app
        .clone()
        .oneshot(
            Request::post("/api/admin/courses")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": course.to_str().unwrap() }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

    let imported = import(&app, &cookie, &course).await;
    assert_eq!(imported.status(), StatusCode::OK);
    assert_private_no_store(&imported);
    let json = json_body(imported).await;
    let course_id = json["course"]["id"].as_str().unwrap().to_owned();
    assert!(course_id.starts_with("course-"));
    assert_eq!(json["course"]["title"], "Física");
    assert!(
        !course_id.contains(course.to_str().unwrap()),
        "a identidade nunca carrega o caminho"
    );

    // Importing the same folder again is refused; an invalid path too.
    let duplicate = import(&app, &cookie, &course).await;
    assert_eq!(duplicate.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(duplicate).await["error"],
        "course_already_registered"
    );

    let missing = import(&app, &cookie, &temp.path().join("nao-existe")).await;
    assert_eq!(missing.status(), StatusCode::BAD_REQUEST);
    assert_eq!(json_body(missing).await["error"], "invalid_course_path");

    // The registry survives a restart of the state before any scan.
    let restarted = AppState::initialize(server_config).await.unwrap();
    let app = build_router(restarted);
    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json = json_body(catalog).await;
    assert_eq!(json["nodes"][0]["course_id"], course_id);

    let rescan = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rescan.status(), StatusCode::OK);
    let json = json_body(rescan).await;
    assert_eq!(json["courses"], 1);
    assert_eq!(json["failed_courses"], 0);
    assert_eq!(json["inserted"], 1);

    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json = json_body(catalog).await;
    let course_node = &json["nodes"][0];
    assert_eq!(course_node["title"], "Física");
    assert_eq!(course_node["role"], "course");
    assert_eq!(course_node["course_id"], course_id);
    // Inside the course the hierarchy re-anchors: a top-level folder that contains only
    // files becomes a module, and each file becomes a lesson of its own (the interface's
    // collapsible presentation), instead of a flat list of loose files.
    let module_node = &course_node["children"][0];
    assert_eq!(module_node["role"], "module");
    assert_eq!(module_node["children"][0]["role"], "lesson");
    assert_eq!(
        module_node["children"][0]["files"][0]["path"],
        "Aula 1/video.mp4"
    );

    // Course media is served with the course+path pair; an unknown course is 404.
    let media = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/api/media?course={course_id}&path=Aula%201/video.mp4"
            ))
            .header("cookie", &cookie)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(media.status(), StatusCode::OK);

    let unknown_course = app
        .clone()
        .oneshot(
            Request::get("/api/media?course=course-unknown&path=Aula%201/video.mp4")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown_course.status(), StatusCode::NOT_FOUND);

    // Removing is idempotent and leaves the catalog empty; the files stay intact.
    let remove = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/courses/{course_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(remove.status(), StatusCode::OK);
    assert_eq!(json_body(remove).await["removed"], true);

    let remove_again = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/courses/{course_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(json_body(remove_again).await["removed"], false);

    let catalog = app
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(json_body(catalog).await["nodes"], serde_json::json!([]));
    assert!(course.join("Aula 1/video.mp4").exists());
}

#[tokio::test]
async fn course_import_requires_admin() {
    let temp = tempfile::tempdir().unwrap();
    let course = temp.path().join("Curso");
    std::fs::create_dir(&course).unwrap();
    let database = Database::open(temp.path().join("courses.sqlite")).unwrap();
    let password_hash = hash_password("senha local longa para aluno").unwrap();
    database
        .connection()
        .execute(
            "INSERT INTO user (user_id, username, password_hash, is_admin, created_at)
             VALUES ('usr-reader', 'reader', ?1, 0, 1)",
            [&password_hash],
        )
        .unwrap();
    drop(database);

    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"reader","password":"senha local longa para aluno"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let cookie = response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();

    let imported = import(&app, &cookie, &course).await;
    assert_eq!(imported.status(), StatusCode::FORBIDDEN);
    assert_private_no_store(&imported);

    let removed = app
        .oneshot(
            Request::delete("/api/admin/courses/course-unknown")
                .header("origin", "http://localhost")
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(removed.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn course_import_requires_authentication() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let response = app
        .oneshot(
            Request::post("/api/admin/courses")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"path":"."}"#))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_private_no_store(&response);
}

#[tokio::test]
async fn media_removal_impact_and_removal_flow() {
    let temp = tempfile::tempdir().unwrap();
    let course = temp.path().join("01 - Física");
    std::fs::create_dir_all(course.join("Aula 1")).unwrap();
    std::fs::write(course.join("Aula 1/video.mp4"), b"video").unwrap();

    let server_config = config(&temp);
    let state = AppState::initialize(server_config).await.unwrap();
    let app = build_router(state);
    let cookie = login(&app).await;

    let imported = import(&app, &cookie, &course).await;
    assert_eq!(imported.status(), StatusCode::OK);
    let json = json_body(imported).await;
    let course_id = json["course"]["id"].as_str().unwrap().to_owned();

    let rescan = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rescan.status(), StatusCode::OK);

    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json = json_body(catalog).await;
    let media_id = json["nodes"][0]["children"][0]["children"][0]["files"][0]["media_id"]
        .as_str()
        .unwrap()
        .to_owned();

    // 1. Query the impact with no progress
    let impact = app
        .clone()
        .oneshot(
            Request::get(format!("/api/admin/media/{media_id}/impact"))
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(impact.status(), StatusCode::OK);
    assert_private_no_store(&impact);
    let impact_json = json_body(impact).await;
    assert_eq!(impact_json["media_id"], media_id);
    assert_eq!(impact_json["progress_owners"], 0);
    assert_eq!(impact_json["already_removed"], false);

    // 2. Record progress on the media to require confirmation
    let record = app
        .clone()
        .oneshot(
            Request::post("/api/study/position")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "media_id": &media_id,
                        "position_seconds": 30
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(record.status(), StatusCode::OK);

    // 3. Query the impact with progress
    let impact = app
        .clone()
        .oneshot(
            Request::get(format!("/api/admin/media/{media_id}/impact"))
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(impact.status(), StatusCode::OK);
    let impact_json = json_body(impact).await;
    assert_eq!(impact_json["progress_owners"], 1);

    // 4. Trying to remove without confirmation must fail with 409 Conflict
    let unconfirmed_remove = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/media/{media_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "confirm_progress": false }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unconfirmed_remove.status(), StatusCode::CONFLICT);
    let err_json = json_body(unconfirmed_remove).await;
    assert_eq!(err_json["error"], "media_removal_needs_confirmation");
    assert_eq!(err_json["progress_owners"], 1);

    // 5. Removing with confirm_progress: true succeeds
    let confirmed_remove = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/media/{media_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "confirm_progress": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(confirmed_remove.status(), StatusCode::OK);
    let outcome_json = json_body(confirmed_remove).await;
    assert_eq!(outcome_json["media_id"], media_id);
    assert_eq!(outcome_json["removed_now"], true);
    assert_eq!(outcome_json["preserved_owners"], 1);

    // 6. Repeating the removal is idempotent (removed_now: false)
    let repeat_remove = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/media/{media_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "confirm_progress": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(repeat_remove.status(), StatusCode::OK);
    let repeat_json = json_body(repeat_remove).await;
    assert_eq!(repeat_json["removed_now"], false);

    // 7. The catalog now omits the removed media
    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json = json_body(catalog).await;
    assert!(
        json["nodes"][0]["children"].as_array().unwrap().is_empty(),
        "o nó de aula sem arquivos não é gerado, deixando children vazio"
    );

    // 8. /api/media now answers 404 for the removed media
    let media = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/api/media?course={course_id}&path=Aula%201/video.mp4"
            ))
            .header("cookie", &cookie)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(media.status(), StatusCode::NOT_FOUND);

    // 9. A rescan neither recreates nor undoes the removal
    let rescan = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rescan.status(), StatusCode::OK);

    let catalog_after_rescan = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let json = json_body(catalog_after_rescan).await;
    assert!(
        json["nodes"][0]["children"].as_array().unwrap().is_empty(),
        "a mídia removida continua fora do catálogo após rescan"
    );

    // 10. Progress is still preserved in the Study read
    let progress = app
        .clone()
        .oneshot(
            Request::get(format!("/api/study/progress?media_id={media_id}"))
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(progress.status(), StatusCode::OK);
    let progress_json = json_body(progress).await;
    assert_eq!(progress_json["recorded"], true);
    assert_eq!(progress_json["position_seconds"], 30);
}

#[tokio::test]
async fn local_users_course_permissions_enforce_catalog_and_media_access() {
    let temp = tempfile::tempdir().unwrap();
    let course_a = temp.path().join("01 - Álgebra");
    let course_b = temp.path().join("02 - Biologia");
    std::fs::create_dir_all(course_a.join("Aula 1")).unwrap();
    std::fs::create_dir_all(course_b.join("Aula 1")).unwrap();
    std::fs::write(course_a.join("Aula 1/video.mp4"), b"video-a").unwrap();
    std::fs::write(course_b.join("Aula 1/video.mp4"), b"video-b").unwrap();

    let server_config = config(&temp);
    let state = AppState::initialize(server_config).await.unwrap();
    let app = build_router(state);
    let admin_cookie = login(&app).await;

    let imported_a = json_body(import(&app, &admin_cookie, &course_a).await).await;
    let imported_b = json_body(import(&app, &admin_cookie, &course_b).await).await;
    let course_a_id = imported_a["course"]["id"].as_str().unwrap().to_owned();
    let course_b_id = imported_b["course"]["id"].as_str().unwrap().to_owned();

    let rescan = app
        .clone()
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rescan.status(), StatusCode::OK);

    // 1. Admin creates a student restricted to course A only
    let create_res = app
        .clone()
        .oneshot(
            Request::post("/api/admin/users")
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "username": "ana",
                        "password": "senha-da-ana-muito-segura",
                        "allowed_course_ids": [&course_a_id]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_res.status(), StatusCode::CREATED);
    let created_user = json_body(create_res).await;
    let ana_id = created_user["user_id"].as_str().unwrap().to_owned();
    assert_eq!(created_user["username"], "ana");
    assert_eq!(created_user["is_admin"], false);
    assert_eq!(
        created_user["allowed_course_ids"],
        serde_json::json!([&course_a_id])
    );

    // 2. Ana faz login
    let ana_login = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"ana","password":"senha-da-ana-muito-segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ana_login.status(), StatusCode::OK);
    let ana_cookie = ana_login.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();

    // 3. Ana cannot access the administrative user routes
    let forbidden_users = app
        .clone()
        .oneshot(
            Request::get("/api/admin/users")
                .header("cookie", &ana_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden_users.status(), StatusCode::FORBIDDEN);

    // 4. Ana's catalog contains only course A
    let ana_catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &ana_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ana_catalog.status(), StatusCode::OK);
    let ana_cat_json = json_body(ana_catalog).await;
    let courses = ana_cat_json["nodes"].as_array().unwrap();
    assert_eq!(courses.len(), 1);
    assert_eq!(courses[0]["course_id"], course_a_id);

    // 5. Ana can access media of course A (200), but gets 404 for media of course B
    let media_a = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/api/media?course={course_a_id}&path=Aula%201/video.mp4"
            ))
            .header("cookie", &ana_cookie)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(media_a.status(), StatusCode::OK);

    let media_b = app
        .clone()
        .oneshot(
            Request::get(format!(
                "/api/media?course={course_b_id}&path=Aula%201/video.mp4"
            ))
            .header("cookie", &ana_cookie)
            .body(Body::empty())
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(media_b.status(), StatusCode::NOT_FOUND);

    // 6. Admin grants unrestricted access (allowed_course_ids: null) to Ana
    let update_res = app
        .clone()
        .oneshot(
            Request::put(format!("/api/admin/users/{ana_id}/courses"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "allowed_course_ids": null }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update_res.status(), StatusCode::OK);

    let ana_catalog_all = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &ana_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let ana_all_json = json_body(ana_catalog_all).await;
    assert_eq!(ana_all_json["nodes"].as_array().unwrap().len(), 2);

    // 7. Admin removes the user Ana and her session stops working
    let delete_res = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/admin/users/{ana_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(delete_res.status(), StatusCode::OK);
    let delete_json = json_body(delete_res).await;
    assert_eq!(delete_json["deleted"], true);

    let ana_after_delete = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &ana_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ana_after_delete.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn course_description_is_admin_and_csrf_gated_validated_and_exposed_in_catalog() {
    let temp = tempfile::tempdir().unwrap();
    let course_dir = temp.path().join("01 - Compilers");
    std::fs::create_dir_all(course_dir.join("01 - Intro")).unwrap();
    std::fs::write(course_dir.join("01 - Intro/video.mp4"), b"video").unwrap();

    let state = AppState::initialize(config(&temp)).await.unwrap();
    let app = build_router(state);
    let admin_cookie = login(&app).await;

    let imported = json_body(import(&app, &admin_cookie, &course_dir).await).await;
    let course_id = imported["course"]["id"].as_str().unwrap().to_owned();

    // Missing Origin header is rejected by CSRF check
    let no_origin = app
        .clone()
        .oneshot(
            Request::put(format!("/api/admin/courses/{course_id}/description"))
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"description":"Notas do curso"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

    // Over 2000 characters is rejected with 422
    let too_long = "a".repeat(2001);
    let invalid = app
        .clone()
        .oneshot(
            Request::put(format!("/api/admin/courses/{course_id}/description"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "description": too_long }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Saving a valid description persists and shows up on /api/catalog
    let saved = app
        .clone()
        .oneshot(
            Request::put(format!("/api/admin/courses/{course_id}/description"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"description":"Curso sobre compiladores."}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(
        json_body(saved).await["description"],
        "Curso sobre compiladores."
    );

    let catalog = app
        .clone()
        .oneshot(
            Request::get("/api/catalog")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(catalog.status(), StatusCode::OK);
    assert_eq!(
        json_body(catalog).await["nodes"][0]["description"],
        "Curso sobre compiladores."
    );

    // Clearing the description removes it cleanly
    let cleared = app
        .oneshot(
            Request::put(format!("/api/admin/courses/{course_id}/description"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"description":"   "}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cleared.status(), StatusCode::OK);
    assert!(json_body(cleared).await["description"].is_null());
}

#[tokio::test]
async fn a_rescan_brings_back_a_course_whose_drive_was_absent_at_start() {
    let temp = tempfile::tempdir().unwrap();
    let course = temp.path().join("drive");
    std::fs::create_dir(&course).unwrap();
    std::fs::write(course.join("01.mp4"), b"video").unwrap();
    let registry = serde_json::json!({ "version": 1, "courses": [
        { "id": "library-1", "path": course.canonicalize().unwrap() }
    ]});
    std::fs::write(temp.path().join("courses.json"), registry.to_string()).unwrap();
    let unplugged = temp.path().join("unplugged");
    std::fs::rename(&course, &unplugged).unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app).await;
    std::fs::rename(&unplugged, &course).unwrap();

    let rescan = app
        .oneshot(
            Request::post("/api/admin/catalog/rescan")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rescan.status(), StatusCode::OK);
    let json = json_body(rescan).await;
    assert_eq!(json["courses"], 1);
    assert_eq!(json["inserted"], 1);
}

#[tokio::test]
async fn course_title_replaces_the_folder_name_in_the_catalog_and_search_and_can_be_cleared() {
    let temp = tempfile::tempdir().unwrap();
    let course_dir = temp.path().join("CRS-101 compilers");
    std::fs::create_dir_all(course_dir.join("01 - Intro")).unwrap();
    std::fs::write(course_dir.join("01 - Intro/video.mp4"), b"video").unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app).await;
    let imported = json_body(import(&app, &cookie, &course_dir).await).await;
    let id = imported["course"]["id"].as_str().unwrap().to_owned();
    let folder_title = imported["course"]["title"].clone();

    let put = async |path: String, origin: &str, body: serde_json::Value| {
        app.clone()
            .oneshot(
                Request::put(path)
                    .header("origin", origin)
                    .header("cookie", &cookie)
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    };
    let get = async |path: &str| {
        json_body(
            app.clone()
                .oneshot(
                    Request::get(path)
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        )
        .await
    };
    let title = format!("/api/admin/courses/{id}/title");
    let local = "http://localhost";

    let given = serde_json::json!({ "title": "  Como nasce um compilador  " });
    let evil = put(title.clone(), "http://evil.example", given.clone()).await;
    assert_eq!(evil.status(), StatusCode::FORBIDDEN);
    for bad in ["a".repeat(201), "duas\nlinhas".to_owned()] {
        let refused = put(title.clone(), local, serde_json::json!({ "title": bad })).await;
        assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }
    let unknown = put(
        "/api/admin/courses/nope/title".to_owned(),
        local,
        given.clone(),
    )
    .await;
    assert_eq!(unknown.status(), StatusCode::NOT_FOUND);

    let saved = put(title.clone(), local, given).await;
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(json_body(saved).await["title"], "Como nasce um compilador");
    assert_eq!(
        get("/api/catalog").await["nodes"][0]["title"],
        "Como nasce um compilador"
    );
    assert_eq!(
        get("/api/search?q=nasce").await["courses"][0]["title"],
        "Como nasce um compilador"
    );
    assert!(course_dir.is_dir(), "the folder keeps its name");

    // Clearing the description must not take the title with it, and the other way round.
    let description = format!("/api/admin/courses/{id}/description");
    put(
        description.clone(),
        local,
        serde_json::json!({ "description": "Resumo" }),
    )
    .await;
    put(
        description,
        local,
        serde_json::json!({ "description": null }),
    )
    .await;
    assert_eq!(
        get("/api/catalog").await["nodes"][0]["title"],
        "Como nasce um compilador"
    );
    put(title, local, serde_json::json!({ "title": "" })).await;
    assert_eq!(get("/api/catalog").await["nodes"][0]["title"], folder_title);
}
