var http = require("http");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var pg = require("pg");

var PORT = 8080;

var db = new pg.Pool({
  connectionString: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/mydb"
});

var sessions = {};

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(title, body) {
  return (
    "<!doctype html>\n" +
    '<html lang="ru">\n<head>\n<meta charset="utf-8" />\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1" />\n' +
    "<title>" + title + "</title>\n" +
    '<link rel="stylesheet" href="style.css" />\n</head>\n' +
    '<body>\n<div class="wrap">\n<section class="card">\n' +
    "<h2>" + title + "</h2>\n" +
    body +
    "</section>\n</div>\n</body>\n</html>\n"
  );
}

function message(text, good) {
  return '<p class="' + (good ? "ok" : "bad") + '">' + text + "</p>\n";
}

function field(label, name, type, extra) {
  return (
    '<div class="pair"><label for="' + name + '">' + label + "</label>\n" +
    '<input id="' + name + '" name="' + name + '" type="' + type + '" ' + (extra || "") + " required /></div>\n"
  );
}

function dbError(res) {
  return function (err) {
    console.log("Ошибка базы: " + err.message);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Ошибка базы данных");
    }
  };
}

function sendHtml(res, html, headers) {
  headers = headers || {};
  headers["Content-Type"] = "text/html; charset=utf-8";
  res.writeHead(200, headers);
  res.end(html);
}

function redirect(res, to, headers) {
  headers = headers || {};
  headers["Location"] = to;
  res.writeHead(302, headers);
  res.end();
}

function readBody(req, callback) {
  var data = "";
  req.on("data", function (chunk) {
    data += chunk;
  });
  req.on("end", function () {
    callback(new URLSearchParams(data));
  });
}

function getUser(req) {
  var cookie = req.headers.cookie || "";
  var parts = cookie.split(";");
  for (var i = 0; i < parts.length; i++) {
    var pair = parts[i].trim().split("=");
    if (pair[0] == "sid" && sessions[pair[1]]) {
      return sessions[pair[1]];
    }
  }
  return null;
}

function isGoodName(text) {
  return /^[A-Za-z0-9]{6,50}$/.test(text);
}

function loginForm(error) {
  return page(
    "Вход",
    (error ? message(error) : "") +
      '<form class="form" action="/login" method="post">\n' +
      field("Логин", "login", "text") +
      field("Пароль", "password", "password") +
      '<button type="submit">Войти</button>\n</form>\n' +
      '<p><a href="/reg">Регистрация</a></p>\n'
  );
}

function regForm(error) {
  return page(
    "Регистрация",
    (error ? message(error) : "") +
      '<p class="hint">Логин и пароль: только английские буквы и цифры, не меньше 6 символов.</p>\n' +
      '<form class="form" action="/reg" method="post">\n' +
      field("Логин", "login", "text") +
      field("Пароль", "password", "password") +
      field("Пароль ещё раз", "password2", "password") +
      '<button type="submit">Зарегистрироваться</button>\n</form>\n' +
      '<p><a href="/">Вход</a></p>\n'
  );
}

function needLogin() {
  return page("Нужна авторизация", '<p>Сначала <a href="/">войдите</a>.</p>\n');
}

function menu() {
  return (
    '<p class="links"><a href="/main">Кабинет</a> <a href="/send">Перевод</a> ' +
    '<a href="/password">Смена пароля</a> <a href="/admin">Пользователи</a> ' +
    '<a href="/exit">Выход</a></p>\n'
  );
}

function mainPage(res, user, note) {
  db.query("SELECT balance FROM users WHERE login = $1", [user]).then(function (result) {
    if (result.rows.length == 0) {
      sendHtml(res, needLogin());
      return;
    }
    sendHtml(
      res,
      page(
        "Личный кабинет",
        menu() + (note || "") +
          "<p>Привет, <b>" + escapeHtml(user) + "</b>!</p>\n" +
          "<p>Ваш баланс: <b>" + result.rows[0].balance + "</b></p>\n"
      )
    );
  }).catch(dbError(res));
}

function sendForm(error) {
  return page(
    "Перевод",
    menu() + (error ? message(error) : "") +
      '<form class="form" action="/send" method="post">\n' +
      field("Кому (логин)", "receiver", "text") +
      field("Сумма", "sum", "number", 'step="0.01" min="0.01"') +
      '<button type="submit">Перевести</button>\n</form>\n'
  );
}

function passwordForm(error) {
  return page(
    "Смена пароля",
    menu() + (error ? message(error) : "") +
      '<form class="form" action="/password" method="post">\n' +
      field("Старый пароль", "old", "password") +
      field("Новый пароль", "new1", "password") +
      field("Новый пароль ещё раз", "new2", "password") +
      '<button type="submit">Сменить</button>\n</form>\n'
  );
}

function adminPage(res, note) {
  db.query("SELECT login, balance FROM users ORDER BY id").then(function (result) {
    var rows = "";
    for (var i = 0; i < result.rows.length; i++) {
      var u = result.rows[i];
      var login = escapeHtml(u.login);
      rows +=
        "<tr><td>" + login + "</td><td>" +
        '<form action="/set" method="post">' +
        '<input type="hidden" name="login" value="' + login + '" />' +
        '<input type="number" step="0.01" min="0" name="balance" value="' + u.balance + '" />' +
        '<button type="submit">Сохранить</button></form></td><td>' +
        '<form action="/delete" method="post">' +
        '<input type="hidden" name="login" value="' + login + '" />' +
        '<button type="submit" class="btn-delete">Удалить</button></form>' +
        "</td></tr>\n";
    }
    sendHtml(
      res,
      page(
        "Пользователи",
        menu() + (note || "") +
          "<table>\n<tr><th>Логин</th><th>Баланс</th><th></th></tr>\n" + rows + "</table>\n"
      )
    );
  }).catch(dbError(res));
}

function handleReg(res, form) {
  var login = form.get("login") || "";
  var password = form.get("password") || "";
  if (!isGoodName(login) || !isGoodName(password)) {
    sendHtml(res, regForm("Логин и пароль: только английские буквы и цифры, от 6 до 50 символов."));
  } else if (password != form.get("password2")) {
    sendHtml(res, regForm("Пароли не совпадают."));
  } else {
    db.query("INSERT INTO users (login, password) VALUES ($1, $2)", [login, password])
      .then(function () {
        sendHtml(res, page("Готово", '<p class="ok">Пользователь ' + login + ' зарегистрирован.</p>\n<p><a href="/">Войти</a></p>\n'));
      })
      .catch(function (err) {
        if (err.code == "23505") {
          sendHtml(res, regForm("Такой логин уже занят."));
        } else {
          dbError(res)(err);
        }
      });
  }
}

function handleLogin(res, form) {
  var name = form.get("login") || "";
  db.query("SELECT password FROM users WHERE login = $1", [name]).then(function (result) {
    if (result.rows.length == 0 || result.rows[0].password != form.get("password")) {
      sendHtml(res, loginForm("Неверный логин или пароль."));
      return;
    }
    var sid = crypto.randomUUID();
    sessions[sid] = name;
    redirect(res, "/main", { "Set-Cookie": "sid=" + sid + "; HttpOnly; Path=/" });
  }).catch(dbError(res));
}

function handleSend(res, user, form) {
  var receiver = form.get("receiver") || "";
  var sum = parseFloat(form.get("sum"));
  if (isNaN(sum) || sum <= 0) {
    sendHtml(res, sendForm("Сумма должна быть положительной."));
    return;
  }
  if (receiver == user) {
    sendHtml(res, sendForm("Нельзя переводить самому себе."));
    return;
  }
  db.connect().then(function (client) {
    function fail(text) {
      return client.query("ROLLBACK").then(function () {
        client.release();
        sendHtml(res, sendForm(text));
      });
    }
    client.query("BEGIN")
      .then(function () {
        return client.query("SELECT id FROM users WHERE login = $1", [receiver]);
      })
      .then(function (result) {
        if (result.rows.length == 0) {
          return fail("Нет такого пользователя.");
        }
        return client
          .query("UPDATE users SET balance = balance - $1 WHERE login = $2 AND balance >= $1", [sum, user])
          .then(function (result) {
            if (result.rowCount == 0) {
              return fail("Недостаточно средств.");
            }
            return client
              .query("UPDATE users SET balance = balance + $1 WHERE login = $2", [sum, receiver])
              .then(function () {
                return client.query("COMMIT");
              })
              .then(function () {
                client.release();
                mainPage(res, user, message("Переведено " + sum + " пользователю " + escapeHtml(receiver) + ".", true));
              });
          });
      })
      .catch(function (err) {
        client.query("ROLLBACK").finally(function () {
          client.release();
        });
        dbError(res)(err);
      });
  }).catch(dbError(res));
}

function handlePassword(res, user, form) {
  var new1 = form.get("new1") || "";
  if (!isGoodName(new1)) {
    sendHtml(res, passwordForm("Новый пароль: только английские буквы и цифры, от 6 до 50 символов."));
  } else if (new1 != form.get("new2")) {
    sendHtml(res, passwordForm("Новые пароли не совпадают."));
  } else {
    db.query("UPDATE users SET password = $1 WHERE login = $2 AND password = $3", [new1, user, form.get("old")])
      .then(function (result) {
        if (result.rowCount == 0) {
          sendHtml(res, passwordForm("Старый пароль неверный."));
        } else {
          mainPage(res, user, message("Пароль изменён.", true));
        }
      })
      .catch(dbError(res));
  }
}

function handleSet(res, form) {
  var balance = parseFloat(form.get("balance"));
  if (isNaN(balance) || balance < 0) {
    adminPage(res, message("Баланс должен быть числом не меньше нуля."));
    return;
  }
  db.query("UPDATE users SET balance = $1 WHERE login = $2", [balance, form.get("login")]).then(function () {
    adminPage(res, message("Баланс сохранён.", true));
  }).catch(dbError(res));
}

function handleDelete(res, user, form) {
  var login = form.get("login");
  db.query("DELETE FROM users WHERE login = $1", [login]).then(function () {
    if (login == user) {
      for (var sid in sessions) {
        if (sessions[sid] == user) delete sessions[sid];
      }
      redirect(res, "/");
      return;
    }
    adminPage(res, message("Пользователь " + escapeHtml(login) + " удалён.", true));
  }).catch(dbError(res));
}

var server = http.createServer(function (req, res) {
  var url = new URL(req.url, "http://localhost");
  var route = url.pathname;
  var post = req.method == "POST";
  var user = getUser(req);

  if (route == "/style.css") {
    res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
    res.end(fs.readFileSync(path.join(__dirname, "style.css")));
  } else if (route == "/") {
    sendHtml(res, loginForm());
  } else if (route == "/login" && post) {
    readBody(req, function (form) { handleLogin(res, form); });
  } else if (route == "/reg" && post) {
    readBody(req, function (form) { handleReg(res, form); });
  } else if (route == "/reg") {
    sendHtml(res, regForm());
  } else if (!user) {
    sendHtml(res, needLogin());
  } else if (route == "/main") {
    mainPage(res, user);
  } else if (route == "/send" && post) {
    readBody(req, function (form) { handleSend(res, user, form); });
  } else if (route == "/send") {
    sendHtml(res, sendForm());
  } else if (route == "/password" && post) {
    readBody(req, function (form) { handlePassword(res, user, form); });
  } else if (route == "/password") {
    sendHtml(res, passwordForm());
  } else if (route == "/admin") {
    adminPage(res);
  } else if (route == "/set" && post) {
    readBody(req, function (form) { handleSet(res, form); });
  } else if (route == "/delete" && post) {
    readBody(req, function (form) { handleDelete(res, user, form); });
  } else if (route == "/exit") {
    for (var sid in sessions) {
      if (sessions[sid] == user) delete sessions[sid];
    }
    redirect(res, "/", { "Set-Cookie": "sid=; Max-Age=0; Path=/" });
  } else {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Страница не найдена");
  }
});

db.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"))
  .then(function () {
    server.listen(PORT, function () {
      console.log("Сервер запущен: http://localhost:" + PORT);
    });
  })
  .catch(function (err) {
    console.log("Не удалось подключиться к базе: " + err.message);
    process.exit(1);
  });
